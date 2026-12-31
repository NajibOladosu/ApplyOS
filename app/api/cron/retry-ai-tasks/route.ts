import { NextRequest, NextResponse } from 'next/server'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import RetryQueueService from '@/shared/infrastructure/ai/retry-queue'
import { parseDocument } from '@/shared/infrastructure/ai'
import { resolveAISource, withAIUser } from '@/shared/infrastructure/ai/connections'
import { AIRateLimitError } from '@/shared/infrastructure/ai/model-manager'
import { isAuthorizedCronRequest } from '@/lib/security/cron-auth'

/**
 * Cron Job: Retry AI tasks that were rate limited
 *
 * This job runs periodically (every 1-2 minutes via Vercel Cron) and:
 * 1. Fetches pending AI tasks from the retry queue that are ready to retry
 * 2. Attempts to retry the task (e.g., parse document)
 * 3. Updates the database on success or queues for next retry on failure
 *
 * Triggered via: `vercel.json` cron configuration
 * Security: Requires `CRON_SECRET` header for authorization
 */

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface AIRetryTask {
  id: string
  user_id: string
  task_type: string
  task_data: {
    documentId?: string
    extractedText?: string
    questionId?: string
    textSource?: string
  }
}

async function retryParseDocument(
  supabaseClient: SupabaseClient,
  task: AIRetryTask
): Promise<boolean> {
  try {
    const { documentId, extractedText } = task.task_data

    if (!extractedText) {
      console.warn(`[Retry] Missing extracted text for document ${documentId}`)
      return false
    }

    // The user, or their own agent, may have analyzed the document in the meantime.
    const { data: document } = await supabaseClient
      .from('documents')
      .select('analysis_status')
      .eq('id', documentId)
      .eq('user_id', task.user_id)
      .maybeSingle()
    if (!document || document.analysis_status === 'success') {
      await RetryQueueService.completeTask(task.id)
      return true
    }

    // A retry must use the billing source chosen when the task was queued.
    // Older queue rows predate source selection and belong to ApplyOS Gemini.
    const queuedSource = task.task_data.textSource ?? 'applyos'
    const currentSource = (await resolveAISource('text', task.user_id)).source
    if (currentSource !== queuedSource) {
      await RetryQueueService.failTask(task.id, `AI source changed from ${queuedSource} to ${currentSource}; retry stopped.`)
      return false
    }

    // Retry the parse operation
    const parsed = await withAIUser(task.user_id, () => parseDocument(extractedText))

    if (!parsed) {
      console.warn(`[Retry] Failed to parse document ${documentId}: empty result`)
      return false
    }

    // Update document with parsed data
    const { error: updateError } = await supabaseClient
      .from('documents')
      .update({
        parsed_data: parsed,
        analysis_status: 'success',
        parsed_at: new Date().toISOString(),
      })
      .eq('id', documentId)
      .eq('user_id', task.user_id)

    if (updateError) {
      console.error(`[Retry] Failed to update document ${documentId}:`, updateError)
      return false
    }

    console.log(`[Retry] Successfully parsed document ${documentId}`)

    // Mark task as completed
    await RetryQueueService.completeTask(task.id)

    return true
  } catch (error) {
    console.error('[Retry] Error in retryParseDocument:', error)

    // If it's a rate limit error, schedule another retry
    if (error instanceof AIRateLimitError) {
      const retryTime = new Date(error.nextAvailableTime)

      await RetryQueueService.retryTask(task.id, retryTime, error.message)

      console.warn(`[Retry] Document re-queued for retry at ${retryTime.toISOString()}`)
      return false
    }

    // For other errors, check attempt count
    const { data: updatedTask } = await supabaseClient
      .from('ai_retry_queue')
      .select('attempt_count, max_attempts')
      .eq('id', task.id)
      .single()

    if (updatedTask && updatedTask.attempt_count >= (updatedTask.max_attempts || 5)) {
      // Max attempts exceeded, mark as failed
      await RetryQueueService.failTask(task.id, `Max retry attempts exceeded: ${String(error)}`)
      console.error(`[Retry] Task ${task.id} failed after max attempts`)
      return false
    }

    // Schedule next retry (exponential backoff: 5 min, 10 min, 20 min, etc.)
    const nextRetryMs = Math.min(1800000, 300000 * Math.pow(2, (updatedTask?.attempt_count || 1) - 1))
    const nextRetryTime = new Date(Date.now() + nextRetryMs)

    await RetryQueueService.retryTask(task.id, nextRetryTime, String(error))
    console.warn(`[Retry] Task re-queued for retry in ${nextRetryMs / 1000}s`)

    return false
  }
}

async function retryGenerateReport(task: AIRetryTask): Promise<boolean> {
  await RetryQueueService.failTask(task.id, 'Report retry is unsupported; no AI request was made.')
  return false
}

async function retryGenerateAnswer(task: AIRetryTask): Promise<boolean> {
  await RetryQueueService.failTask(task.id, 'Answer retry is unsupported; no AI request was made.')
  return false
}

export async function POST(req: NextRequest) {
  try {
    // Verify cron secret (timing-safe, accepts Bearer or x-vercel-cron-secret)
    if (!isAuthorizedCronRequest(req)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    console.log('[Cron] Starting AI task retry job')

    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    if (!serviceRoleKey || !supabaseUrl) {
      return NextResponse.json({ error: 'AI retry service is not configured' }, { status: 503 })
    }
    const supabaseClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })

    // Get pending tasks
    const pendingTasks = await RetryQueueService.getPendingTasks(10)

    if (pendingTasks.length === 0) {
      console.log('[Cron] No pending tasks to retry')
      return NextResponse.json(
        { message: 'No pending tasks', tasksProcessed: 0 },
        { status: 200 }
      )
    }

    console.log(`[Cron] Found ${pendingTasks.length} pending tasks to retry`)

    let successCount = 0
    let failureCount = 0

    // Process each task
    for (const task of pendingTasks as AIRetryTask[]) {
      try {
        let success = false

        switch (task.task_type) {
          case 'parse_document':
            success = await retryParseDocument(supabaseClient, task)
            break
          case 'generate_report':
            success = await retryGenerateReport(task)
            break
          case 'generate_answer':
            success = await retryGenerateAnswer(task)
            break
          default:
            console.warn(`[Cron] Unknown task type: ${task.task_type}`)
            success = false
        }

        if (success) {
          successCount++
        } else {
          failureCount++
        }
      } catch (error) {
        console.error('[Cron] Error processing task:', error)
        failureCount++
      }
    }

    console.log(
      `[Cron] Retry job completed: ${successCount} succeeded, ${failureCount} failed/re-queued`
    )

    return NextResponse.json(
      {
        message: 'Retry job completed',
        tasksProcessed: pendingTasks.length,
        succeeded: successCount,
        failed: failureCount,
      },
      { status: 200 }
    )
  } catch (error) {
    console.error('[Cron] Unexpected error in retry job:', error)
    return NextResponse.json(
      { error: 'Retry job failed', details: String(error) },
      { status: 500 }
    )
  }
}
