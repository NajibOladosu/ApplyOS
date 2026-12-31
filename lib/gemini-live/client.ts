/**
 * Gemini Live API WebSocket Client
 * Handles bidirectional audio streaming with Gemini 2.0 Flash
 */

import { LiveQuotaError } from './errors'
import type {
  LiveSessionConfig,
  ConnectionState,
  GeminiLiveClientEvents,
  SetupMessage,
  ClientMessage,
  ServerMessage,
  ServerContent,
} from './types'

export class GeminiLiveClient {
  private ws: WebSocket | null = null
  private config: LiveSessionConfig
  private connectionState: ConnectionState = 'disconnected'
  private reconnectAttempts = 0
  // Live credentials are single-use. A new connection must request a new token.
  private maxReconnectAttempts = 0
  private reconnectDelay = 2000 // Start with 2 seconds
  private intentionalDisconnect = false // Flag to prevent reconnection after intentional disconnect
  private heartbeatInterval: NodeJS.Timeout | null = null
  private events: Partial<GeminiLiveClientEvents> = {}

  constructor(
    config: LiveSessionConfig,
    events?: Partial<GeminiLiveClientEvents>
  ) {
    this.config = config
    if (events) {
      this.events = events
    }
  }

  /**
   * Register event handlers
   */
  on<K extends keyof GeminiLiveClientEvents>(
    event: K,
    handler: GeminiLiveClientEvents[K]
  ): void {
    this.events[event] = handler as never
  }

  /**
   * Get current connection state
   */
  getState(): ConnectionState {
    return this.connectionState
  }

  /**
   * Connect to Gemini Live API
   */
  async connect(): Promise<void> {
    if (this.connectionState === 'connected' || this.connectionState === 'connecting') {
      console.warn('Already connected or connecting')
      return
    }

    this.connectionState = 'connecting'
    this.reconnectAttempts = 0
    this.intentionalDisconnect = false // Reset flag on new connection

    return this.establishConnection()
  }

  /**
   * Establish WebSocket connection
   */
  private async establishConnection(): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        // Gemini Live API WebSocket endpoint
        const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(this.config.token)}`


        this.ws = new WebSocket(wsUrl)

        // Add connection timeout (10 seconds)
        const connectionTimeout = setTimeout(() => {
          if (this.connectionState === 'connecting') {
            console.error('WebSocket connection timeout')
            this.ws?.close()
            reject(new Error('Connection timeout - Gemini Live API did not respond within 10 seconds'))
          }
        }, 10000)

        this.ws.onopen = () => {
          clearTimeout(connectionTimeout)

          this.connectionState = 'connected'
          this.reconnectAttempts = 0
          this.events.onConnected?.()

          // Send setup message
          this.sendSetup()

          // Start heartbeat
          this.startHeartbeat()

          resolve()
        }

        this.ws.onmessage = async (event) => {
          clearTimeout(connectionTimeout)
          await this.handleMessage(event.data)
        }

        this.ws.onerror = (error) => {
          clearTimeout(connectionTimeout)
          console.error('WebSocket error event:', error)
          console.error('WebSocket readyState:', this.ws?.readyState)
          this.connectionState = 'error'

          // Provide a more detailed error message
          let errorMessage = 'WebSocket connection failed'
          if (this.ws?.readyState === WebSocket.CLOSED) {
            errorMessage += ' - Connection was closed. This may indicate an invalid API key or incorrect endpoint.'
          } else if (this.ws?.readyState === WebSocket.CLOSING) {
            errorMessage += ' - Connection is closing.'
          }

          const detailedError = new Error(errorMessage)
          this.events.onError?.(detailedError)
          reject(detailedError)
        }

        this.ws.onclose = (event) => {
          clearTimeout(connectionTimeout)


          // Provide detailed close reason
          let closeReason = event.reason || 'Connection closed'
          let shouldRetry = true
          let quotaError: LiveQuotaError | null = null

          if (event.code === 1006) {
            closeReason = 'Abnormal closure - possibly network issue or invalid endpoint'
          } else if (event.code === 1008) {
            closeReason = 'Policy violation - possibly invalid API key or authentication failure'
            shouldRetry = false // Don't retry auth failures
          } else if (event.code === 1011) {
            // Check if it's a quota error
            const reason = event.reason?.toLowerCase() || ''
            if (reason.includes('quota') || reason.includes('exceeded')) {
              quotaError = new LiveQuotaError(event.reason)
              closeReason = quotaError.message
              shouldRetry = false // Don't retry quota errors
            } else {
              closeReason = 'Server error - Gemini API encountered an internal error'
            }
          }

          // If connection never opened, reject the promise (check BEFORE changing state)
          const wasConnecting = this.connectionState === 'connecting'

          this.connectionState = 'closed'
          this.stopHeartbeat()
          this.events.onDisconnected?.()

          if (wasConnecting) {
            reject(quotaError ?? new Error(`Connection failed: ${closeReason} (code: ${event.code})`))
          }

          // Attempt reconnection if not a clean close and not a quota/auth error
          // AND not an intentional disconnect
          if (shouldRetry && event.code !== 1000 && this.reconnectAttempts < this.maxReconnectAttempts && !this.intentionalDisconnect) {
            this.attemptReconnect()
          } else if (!shouldRetry) {
            // Notify about non-retryable error
            this.events.onError?.(quotaError ?? new Error(closeReason))
          }
        }
      } catch (error) {
        console.error('Failed to establish connection:', error)
        this.connectionState = 'error'
        reject(error)
      }
    })
  }

  /**
   * Send setup message to configure the session
   */
  private sendSetup(): void {
    // Note: Raw WebSocket JSON uses snake_case, not camelCase
    // Model is required from server (see SPECIALIZED_MODELS.LIVE_AUDIO in model-manager.ts).
    if (!this.config.model) {
      throw new Error('Gemini Live model is required — set via server config (SPECIALIZED_MODELS.LIVE_AUDIO)')
    }
    const setupMessage: { setup: Record<string, unknown> } = {
      setup: {
        model: this.config.model,
        generation_config: {
          response_modalities: ['AUDIO'],
          speech_config: {
            voice_config: {
              prebuilt_voice_config: {
                voice_name: 'Puck', // Professional voice
              },
            },
          },
        },
        // Enable AI speech transcription
        output_audio_transcription: {},
        // Enable user speech transcription
        input_audio_transcription: {},
      },
    }

    // Add system instruction if provided
    if (this.config.systemInstruction) {
      setupMessage.setup.system_instruction = {
        parts: [{ text: this.config.systemInstruction }],
      }
    }

    // Add tools if provided
    if (this.config.tools && this.config.tools.length > 0) {
      setupMessage.setup.tools = this.config.tools
    }


    this.send(setupMessage)
  }

  /**
   * Handle incoming WebSocket messages (supports both text and binary)
   */
  private async handleMessage(data: string | Blob | ArrayBuffer): Promise<void> {
    try {
      // Convert Blob/ArrayBuffer to text if needed
      let messageText: string

      if (data instanceof Blob) {
        // Convert Blob to text
        messageText = await data.text()
      } else if (data instanceof ArrayBuffer) {
        // Convert ArrayBuffer to text
        const decoder = new TextDecoder()
        messageText = decoder.decode(data)
      } else {
        // Already a string
        messageText = data
      }

      // Parse the JSON message
      const message: ServerMessage = JSON.parse(messageText)

      // Handle setup complete
      if (message.setupComplete) {

        this.events.onSetupComplete?.()
        return
      }

      // Handle server content (AI response)
      if (message.serverContent) {
        this.handleServerContent(message.serverContent)
        return
      }

      // Handle tool calls
      if (message.toolCall) {

        this.events.onToolCall?.(message.toolCall)
        return
      }

      // Handle tool call cancellation
      if (message.toolCallCancellation) {

        return
      }
    } catch (error) {
      console.error('Error handling message:', error)
      this.events.onError?.(error as Error)
    }
  }

  /**
   * Handle server content (AI responses)
   */
  private handleServerContent(content: ServerContent): void {

    this.events.onContent?.(content)

    if (content.modelTurn?.parts) {
      for (const part of content.modelTurn.parts) {
        // Handle text response
        if ('text' in part) {

          this.events.onTextResponse?.(part.text)
        }

        // Handle audio response
        if ('inlineData' in part && part.inlineData.mimeType.startsWith('audio/')) {

          this.events.onAudioResponse?.(part.inlineData.data)
        }
      }
    }

    // Handle AI speech transcription (what the AI is saying)
    if (content.outputTranscription?.text) {

      this.events.onOutputTranscription?.(content.outputTranscription.text)
    }

    // Handle user speech transcription (what the user said)
    if (content.inputTranscription?.text) {

      this.events.onInputTranscription?.(content.inputTranscription.text)
    }

    if (content.turnComplete) {

      this.events.onTurnComplete?.()
    }
  }

  /**
   * Send audio chunk to Gemini
   */
  sendAudio(base64Audio: string): void {
    if (this.connectionState !== 'connected') {
      console.warn('Cannot send audio: not connected')
      return
    }

    const message: ClientMessage = {
      realtimeInput: {
        mediaChunks: [
          {
            mimeType: 'audio/pcm;rate=16000',
            data: base64Audio,
          },
        ],
      },
    }

    this.send(message)
  }

  /**
   * Send text message to Gemini
   */
  sendText(text: string): void {
    if (this.connectionState !== 'connected') {
      console.warn('Cannot send text: not connected')
      return
    }

    const message: ClientMessage = {
      clientContent: {
        turns: [
          {
            role: 'user',
            parts: [{ text }],
          },
        ],
        turnComplete: true,
      },
    }

    this.send(message)
  }

  /**
   * Send message to WebSocket
   */
  private send(message: SetupMessage | ClientMessage): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('WebSocket not ready to send')
      return
    }

    try {
      this.ws.send(JSON.stringify(message))
    } catch (error) {
      console.error('Error sending message:', error)
      this.events.onError?.(error as Error)
    }
  }

  /**
   * Start heartbeat to keep connection alive
   */
  private startHeartbeat(): void {
    this.heartbeatInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        // Send empty audio chunk as heartbeat
        this.sendAudio('')
      }
    }, 30000) // Every 30 seconds
  }

  /**
   * Stop heartbeat
   */
  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval)
      this.heartbeatInterval = null
    }
  }

  /**
   * Attempt reconnection with exponential backoff
   */
  private attemptReconnect(): void {
    this.reconnectAttempts++
    const delay = this.reconnectDelay * Math.pow(2, this.reconnectAttempts - 1)

    console.log(
      `Attempting reconnect ${this.reconnectAttempts}/${this.maxReconnectAttempts} in ${delay}ms`
    )

    setTimeout(() => {
      this.establishConnection().catch((error) => {
        console.error('Reconnection failed:', error)
        if (this.reconnectAttempts >= this.maxReconnectAttempts) {
          this.events.onError?.(new Error('Max reconnection attempts reached'))
        }
      })
    }, delay)
  }

  /**
   * Disconnect from Gemini Live API
   */
  disconnect(): void {

    this.intentionalDisconnect = true
    this.stopHeartbeat()

    if (this.ws) {
      this.ws.close(1000, 'Client disconnect')
      this.ws = null
    }

    this.connectionState = 'disconnected'
  }

  /**
   * Check if connected
   */
  isConnected(): boolean {
    return this.connectionState === 'connected' && this.ws?.readyState === WebSocket.OPEN
  }
}
