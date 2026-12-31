"use client"

import { useEffect, useState, useRef } from "react"
import { offerAgentHandoff } from "@/components/agent-handoff/store"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { DashboardLayout } from "@/components/layout/dashboard-layout"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card"
import { Button } from "@/shared/ui/button"
import { Badge } from "@/shared/ui/badge"
import { Textarea } from "@/shared/ui/textarea"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs"
import { StatusPill, PriorityDot, STATUS_META } from "@/components/data/status-pill"
import { motion } from "framer-motion"
import {
  ArrowLeft,
  Wand2,
  ExternalLink,
  Calendar,
  Sparkles,
  Edit,
  RotateCw,
  Loader2,
  ChevronDown,
  Plus,
  X,
  Copy,
  StickyNote,
  ArrowUpDown,
  Mic,
  FileText,
  Trash2,
  MessageSquareText,
  Mail,
} from "lucide-react"
import Link from "next/link"
import type { Application, Question, Document, ApplicationNote, DocumentAnalysis } from "@/types/database"
import {
  addApplicationDocuments,
  getApplication,
  getApplicationDocumentDetails,
  getApplicationDocuments,
  removeApplicationDocument,
  updateApplication,
  updateApplicationDocuments,
} from "@/modules/applications/services/application.service"
import { getQuestionsByApplicationId, updateQuestion, deleteQuestion, createQuestion } from "@/modules/interviews/services/question.service"
import { getDocuments } from "@/modules/documents/services/document.service"
import { JdSummaryCard } from "@/modules/applications/components/jd-summary-card"
import { ContactsTab } from "@/modules/applications/components/contacts-tab"
import { getNotesByApplicationId, createNote, updateNote, deleteNote, togglePinNote } from "@/modules/notes/services/note.service"
import { getInterviewSessions, deleteInterviewSession } from "@/modules/interviews/services/interview.service"
import { EditApplicationModal } from "@/modules/applications/components/modals/edit-application-modal"
import { AddDocumentsModal } from "@/modules/applications/components/modals/add-documents-modal"
import { EditQuestionsModal } from "@/modules/interviews/components/modals/edit-questions-modal"
import { ConfirmModal } from "@/components/modals/confirm-modal"
import { AlertModal } from "@/components/modals/alert-modal"
import { NoteModal } from "@/modules/notes/components/modals/note-modal"
import { NewInterviewModal } from "@/modules/interviews/components/modals/new-interview-modal"
import { InterviewReportModal, type InterviewReportData } from "@/modules/interviews/components/modals/interview-report-modal"
import { NotesCardView } from "@/modules/notes/components/notes-card-view"
import { NotesTimelineView } from "@/modules/notes/components/notes-timeline-view"
import { RegenerateContextModal } from "@/components/modals/regenerate-context-modal"
import type { InterviewSession } from "@/types/database"
import dynamic from "next/dynamic"

const InterviewModeWrapper = dynamic(() => import("@/modules/interviews/components/interview-mode-wrapper").then(mod => mod.InterviewModeWrapper), {
  loading: () => <div className="flex items-center justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
})

const JobFitTab = dynamic(() => import("@/modules/applications/components/job-fit-tab").then(mod => mod.JobFitTab), {
  loading: () => <div className="flex items-center justify-center py-12"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
})

export default function ApplicationDetailPage() {
  const params = useParams()
  const router = useRouter()
  const searchParams = useSearchParams()
  const id = params?.id as string | undefined

  const [application, setApplication] = useState<Application | null>(null)
  const [questions, setQuestions] = useState<Question[]>([])
  const [documents, setDocuments] = useState<Document[]>([])
  const [documentAnalyses, setDocumentAnalyses] = useState<DocumentAnalysis[]>([])
  const [selectedDocumentIds, setSelectedDocumentIds] = useState<string[]>([])
  const [initialSelectedDocumentIds, setInitialSelectedDocumentIds] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<string | null>(null)
  const [regenerating, setRegenerating] = useState<string | "all" | null>(null)
  const [regenerateProgress, setRegenerateProgress] = useState<{ current: number; total: number } | null>(null)
  const [extracting, setExtracting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pendingStatus, setPendingStatus] = useState<Application["status"] | null>(null)
  const [initialStatus, setInitialStatus] = useState<Application["status"] | null>(null)
  const [statusDropdownOpen, setStatusDropdownOpen] = useState(false)
  const [showDocumentModal, setShowDocumentModal] = useState(false)
  const [isAddingDocuments, setIsAddingDocuments] = useState(false)
  const [removingDocumentId, setRemovingDocumentId] = useState<string | null>(null)
  const [documentPickerError, setDocumentPickerError] = useState<string | null>(null)
  const [documentActionError, setDocumentActionError] = useState<string | null>(null)
  // `error` replaces the whole page, which would drop unsaved answers and notes.
  const [aiError, setAiError] = useState<string | null>(null)
  const [_isSavingChanges, setIsSavingChanges] = useState(false)
  const [jobDescriptionExpanded, setJobDescriptionExpanded] = useState(false)
  const [showEditModal, setShowEditModal] = useState(false)
  const [showEditQuestionsModal, setShowEditQuestionsModal] = useState(false)
  const [showExtractConfirmModal, setShowExtractConfirmModal] = useState(false)
  const [successMessage, setSuccessMessage] = useState<string | null>(null)
  const [generatingCoverLetter, setGeneratingCoverLetter] = useState(false)
  const [savingCoverLetter, setSavingCoverLetter] = useState(false)
  const [notes, setNotes] = useState<ApplicationNote[]>([])
  const [notesLoading] = useState(false)
  const [notesViewType, setNotesViewType] = useState<"card" | "timeline">("card")
  const [notesSortOrder, setNotesSortOrder] = useState<"newest" | "oldest">("newest")
  const [showNoteModal, setShowNoteModal] = useState(false)
  const [editingNote, setEditingNote] = useState<ApplicationNote | null>(null)
  const [showNewInterviewModal, setShowNewInterviewModal] = useState(false)
  const [interviewSessions, setInterviewSessions] = useState<InterviewSession[]>([])
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState("questions")
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null)
  const [showDeleteConfirmModal, setShowDeleteConfirmModal] = useState(false)
  const [sessionToDelete, setSessionToDelete] = useState<string | null>(null)
  const [viewingReportSessionId, setViewingReportSessionId] = useState<string | null>(null)
  const [reportData, setReportData] = useState<InterviewReportData | null>(null)
  const [showRegenerateModal, setShowRegenerateModal] = useState(false)
  const [pendingRegenerationTarget, setPendingRegenerationTarget] = useState<string | "all" | null>(null)
  const textareaRefs = new Map<string, HTMLTextAreaElement | null>()
  const coverLetterTextareaRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (!id) return

    const load = async () => {
      setLoading(true)
      setError(null)

      try {
        const [app, qs, docs, relatedDocIds, appNotes, sessions, appDocDetails] = await Promise.all([
          getApplication(id),
          getQuestionsByApplicationId(id),
          getDocuments(),
          getApplicationDocuments(id),
          getNotesByApplicationId(id),
          getInterviewSessions(id),
          // Job Fit history is supplementary. A stale database schema or a
          // transient analyses query must not prevent the application itself
          // from opening.
          getApplicationDocumentDetails(id).catch((analysisError) => {
            console.warn("Unable to load Job Fit history:", analysisError)
            return []
          }),
        ])

        // Merge application-specific analysis into documents
        const docsWithAnalysis = docs.map(doc => {
          const details = appDocDetails.find((d) => d.document_id === doc.id)
          // Always return a new object to avoid mutating 'doc' if it is reused
          // Strictly use the application-specific details. If they don't exist,
          // explicitly set analysis fields to null/default to avoid showing legacy global analysis.
          return {
            ...doc,
            analysis_result: details?.analysis_result || null,
            analysis_status: details?.analysis_status || 'not_analyzed',
            summary_generated_at: details?.summary_generated_at || null
          }
        })

        setApplication(app)
        setQuestions(qs)
        setDocuments(docsWithAnalysis)
        setDocumentAnalyses(appDocDetails as DocumentAnalysis[])
        setNotes(appNotes)
        setInterviewSessions(sessions)
        setPendingStatus(app.status)
        setInitialStatus(app.status)
        setInitialSelectedDocumentIds(relatedDocIds)
        setSelectedDocumentIds(relatedDocIds)
      } catch (err: unknown) {
        console.error("Error loading application detail:", err)
        setError("Unable to load this application. It may not exist or you may not have access.")
      } finally {
        setLoading(false)
      }
    }

    void load()
  }, [id])

  // Load notes view preference and sort order from localStorage
  useEffect(() => {
    if (!id) return
    const savedViewType = localStorage.getItem(`notes-view-${id}`) as "card" | "timeline" | null
    const savedSortOrder = localStorage.getItem(`notes-sort-${id}`) as "newest" | "oldest" | null
    if (savedViewType) setNotesViewType(savedViewType)
    if (savedSortOrder) setNotesSortOrder(savedSortOrder)
  }, [id])

  // Handle URL parameters for tab and session selection
  useEffect(() => {
    const tab = searchParams?.get('tab')
    const session = searchParams?.get('session')

    if (tab) {
      // Preserve old deep links after Analysis and Job Fit were combined.
      setActiveTab(tab === "analysis" ? "job-fit" : tab)
    }

    if (session) {
      setSelectedSessionId(session)
    }
  }, [searchParams])

  const handleRegenerate = async (questionId?: string) => {
    if (!application) return
    setPendingRegenerationTarget(questionId || "all")
    setShowRegenerateModal(true)
  }

  const handleConfirmRegeneration = async (extraContext?: string) => {
    if (!application || !pendingRegenerationTarget) return

    const questionId = pendingRegenerationTarget === "all" ? undefined : pendingRegenerationTarget

    try {
      setRegenerating(pendingRegenerationTarget)
      // Close modal immediately so we show the loading state on buttons
      setShowRegenerateModal(false)

      if (!questionId) {
        // Bulk regen: stream answers as they arrive
        setRegenerateProgress({ current: 0, total: 0 })

        const res = await fetch("/api/questions/regenerate/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ applicationId: application.id, extraContext }),
        })

        if (!res.ok || !res.body) {
          const problem = await res.json().catch(() => null)
          if (!offerAgentHandoff(problem, { kind: "answers", applicationId: application.id })) {
            setAiError(problem?.error || "Your answers could not be generated. Please try again.")
          }
          return
        }

        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ""
        let handedOff = false
        let failure: string | null = null

        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })

          const events = buffer.split("\n\n")
          buffer = events.pop() || ""

          for (const evt of events) {
            const trimmed = evt.trim()
            if (!trimmed) continue
            const lines = trimmed.split("\n")
            const eventLine = lines.find((l) => l.startsWith("event: "))
            const dataLine = lines.find((l) => l.startsWith("data: "))
            if (!eventLine || !dataLine) continue
            const name = eventLine.slice(7).trim()
            let data: unknown
            try {
              data = JSON.parse(dataLine.slice(6))
            } catch {
              continue
            }

            if (name === "start") {
              const startData = data as { total: number }
              setRegenerateProgress({ current: 0, total: startData.total })
            } else if (name === "answer") {
              const updated = data as Question
              setQuestions((prev) =>
                prev.map((q) => (q.id === updated.id ? updated : q))
              )
              setRegenerateProgress((p) =>
                p ? { ...p, current: p.current + 1 } : null
              )
            } else if (name === "error") {
              const errData = data as { questionId: string; message: string; code?: string; retryAfter?: number }
              failure = errData.message
              if (offerAgentHandoff({ ...errData, error: errData.message }, { kind: "answers", applicationId: application.id })) {
                handedOff = true
              }
              setRegenerateProgress((p) =>
                p ? { ...p, current: p.current + 1 } : null
              )
            } else if (name === "done") {
              const summary = data as { successCount: number; total: number }
              if (!handedOff && summary.successCount < summary.total) {
                setAiError(
                  summary.successCount === 0
                    ? failure || "No answers could be generated. Please try again."
                    : `${summary.successCount} of ${summary.total} answers were generated and saved. ${failure ?? ""}`.trim()
                )
              }
            }
          }
        }
      } else {
        // Single question: keep existing non-streaming endpoint
        const response = await fetch("/api/questions/regenerate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            applicationId: application.id,
            questionId,
            extraContext,
          }),
        })

        if (!response.ok) {
          const errorData = await response.json().catch(() => null)
          if (!offerAgentHandoff(errorData, { kind: "answers", applicationId: application.id, questionId })) {
            setAiError(errorData?.error || "Failed to regenerate answers")
          }
          return
        }

        const data = await response.json()
        if (data.questions && data.questions.length > 0) {
          setQuestions((prev) =>
            prev.map((q) => {
              const updated = data.questions.find(
                (uq: Question) => uq.id === q.id
              )
              return updated || q
            })
          )
        }
      }
    } catch (err) {
      console.error("Error regenerating answer:", err)
      setAiError("Failed to regenerate answers. Please try again.")
    } finally {
      setRegenerating(null)
      setPendingRegenerationTarget(null)
      setRegenerateProgress(null)
    }
  }

  const handleExtractQuestions = () => {
    if (!application || !application.url) {
      setError("No application URL found. Please add a URL to the application first.")
      return
    }

    setShowExtractConfirmModal(true)
  }

  const handleConfirmExtractQuestions = async () => {
    if (!application) return

    setExtracting(true)
    setError(null)
    setShowExtractConfirmModal(false)

    try {
      // Call the extract-from-url API
      const response = await fetch('/api/questions/extract-from-url', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url: application.url }),
      })

      const data = await response.json()

      if (!response.ok || !data.questions || data.questions.length === 0) {
        if (!offerAgentHandoff(data, { kind: "extract-questions", applicationId: application.id })) {
          setAiError(data.error || 'No questions could be extracted from the URL.')
        }
        return
      }

      // Delete all existing questions
      await Promise.all(questions.map(q => deleteQuestion(q.id)))

      // Create new questions
      const newQuestions = await Promise.all(
        data.questions.map((questionText: string) =>
          createQuestion({
            application_id: application.id,
            question_text: questionText,
          })
        )
      )

      setQuestions(newQuestions)

      // Show success message
      setSuccessMessage(`Successfully extracted ${newQuestions.length} question(s)!`)
    } catch (err) {
      console.error('Error extracting questions:', err)
      setAiError('Failed to extract questions. Please try again.')
    } finally {
      setExtracting(false)
    }
  }

  const handleStatusChange = async (newStatus: Application["status"]) => {
    if (!application) return
    setIsSavingChanges(true)

    // Optimistic update
    setPendingStatus(newStatus)
    setApplication(prev => prev ? { ...prev, status: newStatus } : null)

    try {
      const previousStatus = application.status
      await updateApplication(application.id, { status: newStatus })

      // Send status update email notification
      try {
        await fetch('/api/notifications/send-status-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            applicationId: application.id,
            applicationTitle: application.title,
            previousStatus,
            newStatus: newStatus,
          }),
        })
      } catch (emailErr) {
        console.error('Failed to send status update email:', emailErr)
      }
    } catch (err) {
      console.error("Error saving status change:", err)
      // Revert on error
      setPendingStatus(application.status)
      setApplication(prev => prev ? { ...prev, status: application.status } : null)
      setError("Failed to update status")
    } finally {
      setIsSavingChanges(false)
    }
  }

  const openDocumentPicker = () => {
    setDocumentPickerError(null)
    setShowDocumentModal(true)
  }

  const closeDocumentPicker = () => {
    if (isAddingDocuments) return
    setShowDocumentModal(false)
    setDocumentPickerError(null)
  }

  const addSelectedDocuments = async (selectedIds: string[]) => {
    if (!application || isAddingDocuments) return

    // The picker only adds new relationships. Existing links are deliberately
    // left untouched so their application-specific analysis history survives.
    const documentIdsToAdd = selectedIds.filter(
      (documentId) => !selectedDocumentIds.includes(documentId)
    )

    if (documentIdsToAdd.length === 0) return

    setIsAddingDocuments(true)
    setDocumentPickerError(null)

    try {
      await addApplicationDocuments(application.id, documentIdsToAdd)
      const newSelectedIds = [...new Set([...selectedDocumentIds, ...documentIdsToAdd])]
      setSelectedDocumentIds(newSelectedIds)
      setInitialSelectedDocumentIds(newSelectedIds)
      setShowDocumentModal(false)
    } catch (err) {
      console.error("Error adding documents:", err)
      setDocumentPickerError("We couldn't add the selected documents. Please try again.")
    } finally {
      setIsAddingDocuments(false)
    }
  }

  const removeDocument = async (docId: string) => {
    if (!application || removingDocumentId) return

    setRemovingDocumentId(docId)
    setDocumentActionError(null)

    try {
      await removeApplicationDocument(application.id, docId)
      setSelectedDocumentIds((current) => current.filter((id) => id !== docId))
      setInitialSelectedDocumentIds((current) => current.filter((id) => id !== docId))
    } catch (err) {
      console.error("Error removing document:", err)
      setDocumentActionError("We couldn't remove this document from the application. Please try again.")
    } finally {
      setRemovingDocumentId(null)
    }
  }

  const _hasChanges = () => {
    const statusChanged = pendingStatus !== initialStatus
    const documentsChanged = selectedDocumentIds.length !== initialSelectedDocumentIds.length ||
      !selectedDocumentIds.every(id => initialSelectedDocumentIds.includes(id))
    return statusChanged || documentsChanged
  }

  const _saveChanges = async () => {
    if (!application) return

    setIsSavingChanges(true)
    try {
      if (pendingStatus && pendingStatus !== application.status) {
        const previousStatus = application.status
        await updateApplication(application.id, { status: pendingStatus })
        setApplication((prev) => prev ? { ...prev, status: pendingStatus } : null)

        // Send status update email notification
        try {
          await fetch('/api/notifications/send-status-email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              applicationId: application.id,
              applicationTitle: application.title,
              previousStatus,
              newStatus: pendingStatus,
            }),
          })
        } catch (emailErr) {
          console.error('Failed to send status update email:', emailErr)
          // Don't fail the save if email fails
        }
      }

      // Save document relationships if they changed
      if (selectedDocumentIds.length !== initialSelectedDocumentIds.length ||
        !selectedDocumentIds.every(id => initialSelectedDocumentIds.includes(id))) {
        await updateApplicationDocuments(application.id, selectedDocumentIds)
      }

      // Update initial states to reflect saved changes
      setInitialStatus(pendingStatus || application.status)
      setInitialSelectedDocumentIds(selectedDocumentIds)
    } catch (err) {
      console.error("Error saving changes:", err)
    } finally {
      setIsSavingChanges(false)
    }
  }

  const handleSaveManual = async (questionId: string, value: string) => {
    setSaving(questionId)
    try {
      const saved = await updateQuestion(questionId, { manual_answer: value })
      setQuestions((prev) => prev.map((q) => (q.id === saved.id ? saved : q)))
    } catch (err) {
      console.error("Error saving answer:", err)
    } finally {
      setSaving(null)
    }
  }

  const handleCopyAIAnswer = async (questionId: string, aiAnswer: string) => {
    // Save the AI answer as manual answer
    await handleSaveManual(questionId, aiAnswer)

    // Update the textarea visual
    const textarea = textareaRefs.get(questionId)
    if (textarea) {
      textarea.value = aiAnswer
    }
  }

  const handleDeleteSession = async (sessionId: string) => {
    if (!id) return
    try {
      await deleteInterviewSession(sessionId)
      // Reload sessions
      const sessions = await getInterviewSessions(id)
      setInterviewSessions(sessions)
      setShowDeleteConfirmModal(false)
      setDeletingSessionId(null)
      setSuccessMessage('Interview session deleted successfully')
      setTimeout(() => setSuccessMessage(null), 3000)
    } catch (err) {
      console.error('Error deleting session:', err)
      setError('Failed to delete interview session')
    }
  }

  const handleGenerateCoverLetter = async () => {
    if (!application) return

    setGeneratingCoverLetter(true)
    setError(null)

    try {
      const response = await fetch("/api/cover-letter/generate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          applicationId: application.id,
        }),
      })

      if (!response.ok) {
        const errorData = await response.json().catch(() => null)
        if (!offerAgentHandoff(errorData, { kind: "cover-letter", applicationId: application.id })) {
          setAiError(errorData?.error || "Failed to generate cover letter")
        }
        return
      }

      const data = await response.json()
      if (data.coverLetter) {
        setApplication((prev) => prev ? { ...prev, ai_cover_letter: data.coverLetter } : null)
      }
    } catch (err) {
      console.error("Error generating cover letter:", err)
      setAiError("Failed to generate cover letter. Please try again.")
    } finally {
      setGeneratingCoverLetter(false)
    }
  }

  const handleSaveManualCoverLetter = async (value: string) => {
    if (!application) return

    setSavingCoverLetter(true)
    try {
      await updateApplication(application.id, { manual_cover_letter: value })
      setApplication((prev) => prev ? { ...prev, manual_cover_letter: value } : null)
    } catch (err) {
      console.error("Error saving cover letter:", err)
    } finally {
      setSavingCoverLetter(false)
    }
  }

  const handleCopyAICoverLetter = async (aiCoverLetter: string) => {
    // Save the AI cover letter as manual cover letter
    await handleSaveManualCoverLetter(aiCoverLetter)

    // Update the textarea visual
    const textarea = coverLetterTextareaRef.current
    if (textarea) {
      textarea.value = aiCoverLetter
    }
  }

  const handleSaveNote = async (noteData: {
    content: string
    category?: string
    is_pinned: boolean
  }) => {
    if (!application) return

    try {
      if (editingNote) {
        const updated = await updateNote(editingNote.id, noteData)
        setNotes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)))
      } else {
        const newNote = await createNote(application.id, noteData)
        setNotes((prev) => [newNote, ...prev])
      }
      setEditingNote(null)
      setShowNoteModal(false)
    } catch (err) {
      console.error("Error saving note:", err)
    }
  }

  const handleDeleteNote = async (noteId: string) => {
    try {
      await deleteNote(noteId)
      setNotes((prev) => prev.filter((n) => n.id !== noteId))
    } catch (err) {
      console.error("Error deleting note:", err)
    }
  }

  const handleTogglePinNote = async (noteId: string, isPinned: boolean) => {
    try {
      const updated = await togglePinNote(noteId, isPinned)
      setNotes((prev) => prev.map((n) => (n.id === updated.id ? updated : n)))
    } catch (err) {
      console.error("Error toggling pin:", err)
    }
  }

  const handleEditNote = (note: ApplicationNote) => {
    setEditingNote(note)
    setShowNoteModal(true)
  }

  const handleNewNote = () => {
    setEditingNote(null)
    setShowNoteModal(true)
  }

  const handleViewReport = (sessionId: string) => {
    setSelectedSessionId(sessionId)
  }

  const handleDeleteInterview = async () => {
    if (!sessionToDelete) return

    setDeletingSessionId(sessionToDelete)
    try {
      await deleteInterviewSession(sessionToDelete)
      setInterviewSessions((prev) => prev.filter((s) => s.id !== sessionToDelete))
      setSessionToDelete(null)
    } catch (err) {
      console.error("Error deleting interview:", err)
      setError("Failed to delete interview. Please try again.")
    } finally {
      setDeletingSessionId(null)
    }
  }


  if (!id) {
    return (
      <DashboardLayout>
        <div className="flex items-center justify-center min-h-[60vh]">
          <p className="text-muted-foreground">Invalid application id.</p>
        </div>
      </DashboardLayout>
    )
  }

  if (loading) {
    return (
      <DashboardLayout>
        <div className="flex items-center justify-center min-h-[60vh]">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </DashboardLayout>
    )
  }

  if (error || !application) {
    return (
      <DashboardLayout>
        <div className="flex flex-col items-center justify-center min-h-[60vh] space-y-4">
          <p className="text-destructive text-sm">
            {error || "Application not found."}
          </p>
          <Button variant="outline" onClick={() => router.push("/applications")}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to Applications
          </Button>
        </div>
      </DashboardLayout>
    )
  }

  const statusLabel: Record<Application["status"], string> = {
    draft: "Draft",
    submitted: "Submitted",
    in_review: "In Review",
    interview: "Interview",
    offer: "Offer",
    rejected: "Rejected",
  }

  const priorityColor: Record<Application["priority"], string> = {
    low: "bg-primary",
    medium: "bg-yellow-500",
    high: "bg-destructive",
  }

  return (
    <DashboardLayout>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col gap-4">
          <Link
            href="/applications"
            className="inline-flex w-fit items-center gap-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Applications
          </Link>

          <div className="flex flex-col gap-4 border-b border-border/60 pb-5 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <StatusPill status={application.status} />
                <PriorityDot priority={application.priority} />
                {application.archived ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/60 px-2.5 py-1 text-xs font-medium text-muted-foreground">
                    Archived
                  </span>
                ) : null}
              </div>
              <h1 className="mt-3 break-words font-display text-[26px] font-bold leading-tight tracking-[-0.02em] text-foreground md:text-[30px]">
                {application.title}
              </h1>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
                {application.company && <span className="font-medium text-foreground/80">{application.company}</span>}
                <span className="capitalize">{application.type}</span>
                {application.deadline && (
                  <span className="flex items-center gap-1.5">
                    <Calendar className="h-3.5 w-3.5" />
                    {new Date(application.deadline).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })}
                  </span>
                )}
                {application.url && (
                  <a
                    href={application.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1 font-medium text-primary-strong transition-opacity hover:opacity-75 dark:text-primary"
                  >
                    <span className="max-w-[220px] truncate">View posting</span>
                    <ExternalLink className="h-3 w-3 shrink-0" />
                  </a>
                )}
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setShowEditModal(true)} className="h-9 rounded-lg">
                <Edit className="mr-1.5 h-3.5 w-3.5" />
                Edit
              </Button>
              <Button
                size="sm"
                asChild
                className="h-9 rounded-lg bg-primary text-primary-foreground shadow-[0_4px_14px_-4px_rgba(24,187,112,0.5)] hover:bg-primary"
              >
                <Link href="/apply">
                  <Wand2 className="mr-1.5 h-3.5 w-3.5" />
                  Apply Kit
                </Link>
              </Button>
            </div>
          </div>
        </div>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-6">
            {/* Job description — collapsed into the rail below; the tabs are
                the work surface, so they lead the layout */}

          {/* Tabs */}
          <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
            <div className="mb-6 overflow-x-auto">
              <TabsList className="w-full min-w-0 sm:w-auto">
                <TabsTrigger value="questions">Questions</TabsTrigger>
                <TabsTrigger value="cover-letter">Cover Letter</TabsTrigger>
                <TabsTrigger value="job-fit">Job Fit</TabsTrigger>
                <TabsTrigger value="contacts">Contacts</TabsTrigger>
                <TabsTrigger value="notes">Notes</TabsTrigger>
                <TabsTrigger value="interview">Interview</TabsTrigger>
              </TabsList>
            </div>

            {/* Questions Tab */}
            <TabsContent value="questions" className="space-y-6 mt-0">
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <h2 className="font-display flex items-center gap-2 text-xl font-bold tracking-tight sm:text-2xl">
                    <MessageSquareText className="h-6 w-6 text-foreground dark:text-primary" />
                    Application Questions
                  </h2>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleExtractQuestions}
                      disabled={extracting || regenerating !== null || !application.url}
                      title={!application.url ? "Add a URL to the application first" : "Extract questions from the application URL"}
                    >
                      {extracting ? (
                        <>
                          <Loader2 className="mr-2 h-3 w-3 animate-spin" />
                          Extracting...
                        </>
                      ) : (
                        <>
                          <Sparkles className="mr-2 h-4 w-4" />
                          Extract Questions
                        </>
                      )}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setShowEditQuestionsModal(true)}
                      disabled={regenerating !== null || extracting}
                      title="Edit, delete, or add new questions"
                    >
                      <Edit className="mr-2 h-4 w-4" />
                      Edit Questions
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleRegenerate()}
                      disabled={regenerating !== null || questions.length === 0}
                    >
                      {regenerating === "all" ? (
                        <>
                          <Loader2 className="mr-2 h-3 w-3 animate-spin" />
                          {regenerateProgress && regenerateProgress.total > 0
                            ? `Generating ${regenerateProgress.current}/${regenerateProgress.total}...`
                            : "Generating..."}
                        </>
                      ) : (
                        <>
                          <Sparkles className="mr-2 h-4 w-4" />
                          Generate All
                        </>
                      )}
                    </Button>
                  </div>
                </div>

                {questions.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No questions found for this application yet. {application.url ? "Click 'Extract Questions' above to automatically extract questions from the application URL, or" : "You can"} add questions when creating or editing the application.
                  </p>
                ) : (
                  questions.map((question, index) => (
                    <motion.div
                      key={question.id}
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.3, delay: index * 0.1 }}
                    >
                      <Card>
                        <CardHeader className="p-4 sm:p-6">
                          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 sm:gap-4">
                            <div className="flex-1 min-w-0">
                              <CardTitle className="text-base sm:text-lg">
                                Question {index + 1}
                              </CardTitle>
                              <CardDescription className="text-sm sm:text-base font-medium text-foreground break-words">
                                {question.question_text}
                              </CardDescription>
                            </div>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleRegenerate(question.id)}
                              disabled={regenerating === question.id || regenerating === "all"}
                              className="shrink-0 text-xs sm:text-sm self-end sm:self-start"
                            >
                              {regenerating === question.id ? (
                                <>
                                  <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
                                  {question.ai_answer ? "Regenerating" : "Generating"}
                                </>
                              ) : (
                                <>
                                  <RotateCw className="mr-1.5 h-3 w-3" />
                                  {question.ai_answer ? "Regenerate" : "Generate"}
                                </>
                              )}
                            </Button>
                          </div>
                        </CardHeader>
                        <CardContent className="space-y-4">
                          <div>
                            <div className="flex items-center space-x-2 mb-2">
                              <Sparkles className="h-4 w-4 text-primary" />
                              <p className="text-sm font-medium">AI-Generated Answer</p>
                            </div>
                            <Textarea
                              value={question.ai_answer || ""}
                              rows={5}
                              className="resize-none"
                              readOnly
                              placeholder="No AI-generated answer yet."
                            />
                          </div>

                          {question.ai_answer && (
                            <div className="flex justify-center">
                              <Button
                                variant="outline"
                                size="icon"
                                onClick={() => handleCopyAIAnswer(question.id, question.ai_answer || "")}
                                disabled={saving === question.id}
                                className="hover:bg-primary hover:shadow-[0_4px_16px_-4px_rgba(24,187,112,0.5)] group"
                                title="Copy AI answer to your edited answer"
                              >
                                <Copy className="h-4 w-4 text-primary group-hover:text-background" />
                              </Button>
                            </div>
                          )}

                          <div>
                            <p className="text-xs text-muted-foreground mb-1">
                              Your edited answer (saved privately for this application)
                            </p>
                            <Textarea
                              ref={(el) => {
                                if (el) textareaRefs.set(question.id, el)
                              }}
                              defaultValue={question.manual_answer || ""}
                              rows={4}
                              onBlur={(e) =>
                                e.target.value !== (question.manual_answer || "")
                                  ? handleSaveManual(question.id, e.target.value)
                                  : undefined
                              }
                              disabled={saving === question.id}
                            />
                            {saving === question.id && (
                              <p className="text-xs text-muted-foreground mt-1">
                                Saving...
                              </p>
                            )}
                          </div>
                        </CardContent>
                      </Card>
                    </motion.div>
                  ))
                )}
              </div>
            </TabsContent>

            {/* Cover Letter Tab */}
            <TabsContent value="cover-letter" className="space-y-6 mt-0">
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <h2 className="font-display flex items-center gap-2 text-xl font-bold tracking-tight sm:text-2xl">
                    <Mail className="h-6 w-6 text-foreground dark:text-primary" />
                    Cover Letter
                  </h2>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={handleGenerateCoverLetter}
                    disabled={generatingCoverLetter}
                  >
                    {generatingCoverLetter ? (
                      <>
                        <Loader2 className="mr-2 h-3 w-3 animate-spin" />
                        Generating...
                      </>
                    ) : (
                      <>
                        <Sparkles className="mr-2 h-4 w-4" />
                        Generate Cover Letter
                      </>
                    )}
                  </Button>
                </div>

                {application?.ai_cover_letter && (
                  <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.3 }}
                  >
                    <Card>
                      <CardHeader className="p-4 sm:p-6">
                        <CardTitle className="text-base sm:text-lg">Generated Cover Letter</CardTitle>
                      </CardHeader>
                      <CardContent className="p-4 sm:p-6">
                        <div className="flex flex-col lg:flex-row gap-4 lg:gap-6">
                          {/* AI-Generated Cover Letter */}
                          <div className="flex-1 flex flex-col">
                            <div className="flex items-center space-x-2 mb-2">
                              <Sparkles className="h-4 w-4 text-primary" />
                              <p className="text-sm font-medium">AI-Generated Cover Letter</p>
                            </div>
                            <Textarea
                              value={application.ai_cover_letter || ""}
                              className="resize-none flex-1 min-h-[400px]"
                              readOnly
                              placeholder="No AI-generated cover letter yet."
                            />
                          </div>

                          {/* Copy Button */}
                          <div className="flex items-center justify-center lg:flex-col gap-2 lg:gap-0">
                            <Button
                              variant="outline"
                              size="icon"
                              onClick={() => handleCopyAICoverLetter(application.ai_cover_letter || "")}
                              disabled={savingCoverLetter}
                              className="hover:bg-primary hover:shadow-[0_4px_16px_-4px_rgba(24,187,112,0.5)] group"
                              title="Copy AI cover letter to your edited cover letter"
                            >
                              <Copy className="h-4 w-4 text-primary group-hover:text-background" />
                            </Button>
                          </div>

                          {/* Your Edited Cover Letter */}
                          <div className="flex-1 flex flex-col">
                            <p className="text-xs text-muted-foreground mb-2">
                              Your edited cover letter (saved privately for this application)
                            </p>
                            <Textarea
                              ref={coverLetterTextareaRef}
                              defaultValue={application.manual_cover_letter || ""}
                              className="resize-none flex-1 min-h-[400px]"
                              onBlur={(e) =>
                                e.target.value !== (application.manual_cover_letter || "")
                                  ? handleSaveManualCoverLetter(e.target.value)
                                  : undefined
                              }
                              disabled={savingCoverLetter}
                            />
                            {savingCoverLetter && (
                              <p className="text-xs text-muted-foreground mt-1">
                                Saving...
                              </p>
                            )}
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  </motion.div>
                )}
              </div>
            </TabsContent>

            {/* Combined Job Fit + resume analysis workflow */}
            <TabsContent value="job-fit" className="mt-6">
              <JobFitTab
                application={application}
                documents={documents.filter(d => selectedDocumentIds.includes(d.id))}
                analyses={documentAnalyses}
              />
            </TabsContent>

            {/* Contacts Tab */}
            <TabsContent value="contacts" className="mt-6">
              <ContactsTab applicationId={application.id} />
            </TabsContent>

            {/* Notes Tab */}
            <TabsContent value="notes" className="space-y-6 mt-0">
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <h2 className="font-display flex items-center gap-2 text-xl font-bold tracking-tight sm:text-2xl">
                    <StickyNote className="h-6 w-6 text-foreground dark:text-primary" />
                    Notes
                  </h2>
                  <div className="flex flex-wrap gap-2">
                    <div className="flex items-center gap-1 border border-input rounded-lg p-1">
                      <Button
                        variant={notesViewType === "card" ? "default" : "ghost"}
                        size="sm"
                        onClick={() => {
                          setNotesViewType("card")
                          localStorage.setItem(`notes-view-${id}`, "card")
                        }}
                        className="text-xs"
                      >
                        Card View
                      </Button>
                      <Button
                        variant={notesViewType === "timeline" ? "default" : "ghost"}
                        size="sm"
                        onClick={() => {
                          setNotesViewType("timeline")
                          localStorage.setItem(`notes-view-${id}`, "timeline")
                        }}
                        className="text-xs"
                      >
                        Timeline
                      </Button>
                    </div>
                    <Button
                      variant="outline"
                      onClick={() => {
                        const newOrder = notesSortOrder === "newest" ? "oldest" : "newest"
                        setNotesSortOrder(newOrder)
                        localStorage.setItem(`notes-sort-${id}`, newOrder)
                      }}
                      title={`Currently: ${notesSortOrder === "newest" ? "Newest First" : "Oldest First"}`}
                    >
                      <ArrowUpDown className="h-4 w-4 mr-2" />
                      {notesSortOrder === "newest" ? "Newest" : "Oldest"}
                    </Button>
                    <Button
                      onClick={handleNewNote}
                      className="flex-1 rounded-lg font-semibold shadow-[0_4px_14px_-4px_rgba(24,187,112,0.5)] sm:flex-none"
                    >
                      <Plus className="h-4 w-4 mr-2" />
                      Add Note
                    </Button>
                  </div>
                </div>

                {notesLoading ? (
                  <div className="flex items-center justify-center py-8">
                    <Loader2 className="h-8 w-8 animate-spin text-primary" />
                  </div>
                ) : (() => {
                  // Sort notes based on notesSortOrder
                  const sortedNotes = [...notes].sort((a, b) => {
                    // Keep pinned notes first
                    if (a.is_pinned !== b.is_pinned) {
                      return a.is_pinned ? -1 : 1
                    }
                    // Then sort by date
                    const dateA = new Date(a.created_at).getTime()
                    const dateB = new Date(b.created_at).getTime()
                    return notesSortOrder === "newest" ? dateB - dateA : dateA - dateB
                  })

                  return notesViewType === "card" ? (
                    <NotesCardView
                      notes={sortedNotes}
                      onEdit={handleEditNote}
                      onDelete={handleDeleteNote}
                      onTogglePin={handleTogglePinNote}
                    />
                  ) : (
                    <NotesTimelineView
                      notes={sortedNotes}
                      onEdit={handleEditNote}
                      onDelete={handleDeleteNote}
                      onTogglePin={handleTogglePinNote}
                    />
                  )
                })()}
              </div>
            </TabsContent>

            {/* Interview Tab */}
            <TabsContent value="interview" className="mt-0">
              <div>
                {selectedSessionId ? (
                  // Show session detail when a session is selected
                  <InterviewModeWrapper
                    sessionId={selectedSessionId}
                    onComplete={async () => {
                      // Reload sessions to update completion status
                      try {
                        const sessions = await getInterviewSessions(id!)
                        setInterviewSessions(sessions)
                        setSelectedSessionId(null) // Go back to list
                      } catch (err) {
                        console.error('Error reloading sessions:', err)
                      }
                    }}
                    onBack={() => setSelectedSessionId(null)}
                  />
                ) : (
                  <>
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <h2 className="font-display flex items-center gap-2 text-xl font-bold tracking-tight sm:text-2xl">
                        <Mic className="h-6 w-6 text-foreground dark:text-primary" />
                        Mock Interview
                      </h2>
                      <Button
                        className="flex-1 rounded-lg font-semibold shadow-[0_4px_14px_-4px_rgba(24,187,112,0.5)] sm:flex-none"
                        onClick={() => setShowNewInterviewModal(true)}
                      >
                        <Plus className="h-4 w-4 mr-2" />
                        New Interview
                      </Button>
                    </div>

                    {interviewSessions.length === 0 ? (
                      // Empty state when no sessions
                      <Card className="border-2">
                        <CardContent className="pt-6">
                          <div className="text-center py-12">
                            <Mic className="h-16 w-16 mx-auto mb-4 text-muted-foreground/50" />
                            <h3 className="font-display mb-2 text-lg font-bold tracking-tight">AI-Powered Interview Practice</h3>
                            <p className="text-muted-foreground max-w-md mx-auto mb-6">
                              Practice your interview skills with AI-generated questions tailored to your application.
                              Get real-time feedback and improve your responses.
                            </p>
                            <Button
                              className="rounded-lg font-semibold shadow-[0_4px_14px_-4px_rgba(24,187,112,0.5)]"
                              onClick={() => setShowNewInterviewModal(true)}
                            >
                              <Plus className="h-5 w-5 mr-2" />
                              Start Your First Interview
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    ) : (
                      // Session list when sessions exist
                      <div className="grid grid-cols-1 gap-4">
                        {interviewSessions.map((session) => {
                          const sessionTypeLabels: Record<string, string> = {
                            behavioral: "Behavioral",
                            technical: "Technical",
                            mixed: "Mixed",
                            resume_grill: "Resume Grill",
                            company_specific: "Company-Specific"
                          }

                          const difficultyColors = {
                            easy: "bg-primary/10 text-primary-strong dark:text-primary",
                            medium: "bg-yellow-500/10 text-yellow-700 dark:text-yellow-400",
                            hard: "bg-destructive/10 text-destructive"
                          }

                          const progress = session.total_questions > 0
                            ? (session.answered_questions / session.total_questions) * 100
                            : 0

                          const avgScore = session.average_score || 0

                          return (
                            <motion.div
                              key={session.id}
                              initial={{ opacity: 0, y: 20 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.3 }}
                            >
                              <Card
                                className="group cursor-pointer hover:border-primary/50 transition-all duration-300 hover:shadow-lg hover:shadow-primary/10 relative overflow-hidden bg-card/50 backdrop-blur-sm"
                                onClick={() => setSelectedSessionId(session.id)}
                              >
                                {/* Gradient overlay on hover */}
                                <div className="absolute inset-0 bg-gradient-to-br from-primary/5 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 pointer-events-none" />

                                <CardHeader className="pb-3">
                                  <div className="flex items-start justify-between gap-3">
                                    <div className="flex-1 min-w-0">
                                      <div className="flex items-center gap-2 flex-wrap mb-2">
                                        <CardTitle className="text-lg font-bold">
                                          {sessionTypeLabels[session.session_type] || session.session_type}
                                        </CardTitle>
                                        {session.company_name && (
                                          <Badge variant="outline" className="text-xs font-medium">
                                            {session.company_name}
                                          </Badge>
                                        )}
                                      </div>
                                      <CardDescription className="text-xs flex items-center gap-2">
                                        <Calendar className="h-3 w-3" />
                                        {new Date(session.created_at).toLocaleDateString()} at{' '}
                                        {new Date(session.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                      </CardDescription>
                                    </div>
                                    <div className="flex flex-col gap-2 items-end shrink-0">
                                      <div className="flex items-center gap-2">
                                        <Badge
                                          variant="outline"
                                          className={`capitalize font-semibold ${session.difficulty ? difficultyColors[session.difficulty] : ''}`}
                                        >
                                          {session.difficulty || 'medium'}
                                        </Badge>
                                        {(session.status === 'completed' || progress === 100) && (
                                          <Badge className="border-0 bg-primary text-primary-foreground shadow-sm">
                                            ✓ Completed
                                          </Badge>
                                        )}
                                      </div>
                                      {session.answered_questions > 0 && (
                                        <div className="flex items-center gap-1.5">
                                          <div className={`flex items-center justify-center h-7 w-7 rounded-full ${avgScore >= 8 ? 'bg-primary/10 border border-primary/30' :
                                            avgScore >= 6 ? 'bg-yellow-500/10 border border-yellow-500/30' :
                                              'bg-destructive/10 border border-destructive/30'
                                            }`}>
                                            <span className={`text-xs font-bold ${avgScore >= 8 ? 'text-primary-strong dark:text-primary' :
                                              avgScore >= 6 ? 'text-yellow-600 dark:text-yellow-400' :
                                                'text-destructive'
                                              }`}>
                                              {avgScore.toFixed(1)}
                                            </span>
                                          </div>
                                          <span className="text-xs text-muted-foreground font-medium">Avg Score</span>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </CardHeader>

                                <CardContent className="space-y-4 pb-4">
                                  {/* Progress Section */}
                                  <div className="space-y-2">
                                    <div className="flex justify-between items-center text-sm">
                                      <span className="text-muted-foreground font-medium">Progress</span>
                                      <div className="flex items-center gap-2">
                                        <span className="font-semibold text-foreground">
                                          {session.answered_questions} / {session.total_questions}
                                        </span>
                                        <span className="text-xs text-muted-foreground">
                                          ({Math.round(progress)}%)
                                        </span>
                                      </div>
                                    </div>
                                    <div className="relative h-2.5 w-full bg-secondary/50 rounded-full overflow-hidden border border-border/50">
                                      <div
                                        className="h-full bg-gradient-to-r from-primary via-primary to-primary/80 transition-all duration-500 ease-out relative"
                                        style={{ width: `${progress}%` }}
                                      >
                                        <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/20 to-transparent animate-shimmer" />
                                      </div>
                                    </div>
                                  </div>

                                  {/* Action Buttons */}
                                  <div className="flex gap-2 pt-2">
                                    {(session.status === 'completed' || progress === 100) && (
                                      <Button
                                        variant="outline"
                                        size="sm"
                                        className="flex-1 rounded-lg text-primary border-primary/50 shadow-sm transition-all hover:bg-primary hover:text-primary-foreground hover:shadow-[0_4px_16px_-4px_rgba(24,187,112,0.5)] group/btn"
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          handleViewReport(session.id)
                                        }}
                                      >
                                        <FileText className="h-4 w-4 mr-2 group-hover/btn:scale-110 transition-transform" />
                                        View Report
                                      </Button>
                                    )}
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      className={`rounded-lg text-destructive border-destructive/50 hover:bg-destructive hover:text-white transition-all ${!(session.status === 'completed' || progress === 100) ? 'flex-1' : ''
                                        }`}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        setSessionToDelete(session.id)
                                      }}
                                      disabled={deletingSessionId === session.id}
                                    >
                                      {deletingSessionId === session.id ? (
                                        <>
                                          <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                                          Deleting...
                                        </>
                                      ) : (
                                        <>
                                          <Trash2 className="h-4 w-4 mr-2" />
                                          Delete
                                        </>
                                      )}
                                    </Button>
                                  </div>
                                </CardContent>
                              </Card>
                            </motion.div>
                          )
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            </TabsContent>
          </Tabs>
          </div>

          {/* Rail — the details you want visible while working in any tab */}
          <aside className="space-y-5 lg:sticky lg:top-6 lg:self-start">
            <section className="rounded-2xl border border-border/70 bg-card">
              <div className="border-b border-border/60 px-4 py-3">
                <h2 className="font-display text-[14px] font-bold tracking-tight text-foreground">Details</h2>
              </div>
              <dl className="divide-y divide-border/50 text-[13px]">
                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <dt className="text-muted-foreground">Status</dt>
                  <dd className="relative">
                    <button
                      onClick={() => setStatusDropdownOpen(!statusDropdownOpen)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-background px-2.5 py-1 text-[13px] font-medium capitalize transition-colors hover:border-primary/40"
                      aria-haspopup="listbox"
                      aria-expanded={statusDropdownOpen}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${STATUS_META[application.status].dot}`} aria-hidden />
                      {statusLabel[pendingStatus || application.status]}
                      <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                    </button>
                    {statusDropdownOpen && (
                      <div className="absolute right-0 top-full z-50 mt-1.5 w-44 rounded-xl border border-border/70 bg-card p-1 shadow-xl">
                        {(Object.keys(statusLabel) as Array<keyof typeof statusLabel>).map((status) => (
                          <button
                            key={status}
                            onClick={() => {
                              handleStatusChange(status)
                              setStatusDropdownOpen(false)
                            }}
                            className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] transition-colors ${
                              pendingStatus === status
                                ? "bg-primary/10 font-medium text-primary-strong dark:text-primary"
                                : "text-foreground hover:bg-muted/70"
                            }`}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${STATUS_META[status].dot}`} aria-hidden />
                            {statusLabel[status]}
                          </button>
                        ))}
                      </div>
                    )}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <dt className="text-muted-foreground">Priority</dt>
                  <dd>
                    <PriorityDot priority={application.priority} />
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <dt className="text-muted-foreground">Deadline</dt>
                  <dd className="font-medium text-foreground">
                    {application.deadline
                      ? new Date(application.deadline).toLocaleDateString(undefined, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })
                      : "No deadline"}
                  </dd>
                </div>

                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <dt className="text-muted-foreground">Type</dt>
                  <dd className="font-medium capitalize text-foreground">{application.type}</dd>
                </div>

                <div className="flex items-center justify-between gap-3 px-4 py-3">
                  <dt className="text-muted-foreground">Added</dt>
                  <dd className="font-medium text-foreground">
                    {new Date(application.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                  </dd>
                </div>
              </dl>
            </section>

            <section className="rounded-2xl border border-border/70 bg-card">
              <div className="flex items-center justify-between gap-2 border-b border-border/60 px-4 py-3">
                <h2 className="font-display text-[14px] font-bold tracking-tight text-foreground">Context</h2>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                  onClick={openDocumentPicker}
                >
                  <Plus className="mr-1 h-3 w-3" />
                  Add
                </Button>
              </div>

              {selectedDocumentIds.length === 0 ? (
                <p className="px-4 py-4 text-xs leading-relaxed text-muted-foreground">
                  No documents linked. Add a resume or cover letter to ground this application&apos;s AI answers.
                </p>
              ) : (
                <ul className="divide-y divide-border/50">
                  {selectedDocumentIds.map((docId) => {
                    const doc = documents.find((d) => d.id === docId)
                    if (!doc) return null
                    return (
                      <li key={doc.id} className="group flex items-center gap-2.5 px-4 py-2.5">
                        <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-medium text-foreground">{doc.file_name}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {((doc.file_size || 0) / 1024).toFixed(0)} KB ·{" "}
                            {doc.analysis_status === "success" ? "Analyzed" : "Not analyzed"}
                          </p>
                        </div>
                        <button
                          onClick={() => void removeDocument(doc.id)}
                          disabled={removingDocumentId !== null}
                          className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive focus:opacity-100 disabled:cursor-not-allowed disabled:opacity-50 group-hover:opacity-100"
                          title="Remove document"
                          aria-label={`Remove ${doc.file_name}`}
                        >
                          {removingDocumentId === doc.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <X className="h-3 w-3" />
                          )}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>

            {application.job_description ? (
              <section className="rounded-2xl border border-border/70 bg-card">
                <div className="border-b border-border/60 px-4 py-3">
                  <h2 className="font-display text-[14px] font-bold tracking-tight text-foreground">
                    {application.type === "scholarship" ? "Scholarship notes" : "Job description"}
                  </h2>
                </div>
                <p className="max-h-64 overflow-y-auto whitespace-pre-wrap px-4 py-3 text-[13px] leading-relaxed text-muted-foreground">
                  {application.job_description}
                </p>
              </section>
            ) : null}
          </aside>
        </div>
      </div>

      {/* Document picker */}
      <AddDocumentsModal
        isOpen={showDocumentModal}
        documents={documents}
        linkedDocumentIds={selectedDocumentIds}
        isSaving={isAddingDocuments}
        error={documentPickerError}
        onClose={closeDocumentPicker}
        onAdd={(documentIds) => void addSelectedDocuments(documentIds)}
        onClearError={() => setDocumentPickerError(null)}
      />

      {/* Note Modal */}
      <NoteModal
        isOpen={showNoteModal}
        onClose={() => {
          setShowNoteModal(false)
          setEditingNote(null)
        }}
        onSave={handleSaveNote}
        initialNote={
          editingNote
            ? {
              content: editingNote!.content,
              category: editingNote!.category,
              is_pinned: editingNote!.is_pinned,
            }
            : undefined
        }
      />

      {/* New Interview Modal */}
      <NewInterviewModal
        isOpen={showNewInterviewModal}
        onClose={() => setShowNewInterviewModal(false)}
        onSuccess={async (sessionId) => {
          setShowNewInterviewModal(false)
          setSuccessMessage('Interview session created! Start practicing now.')
          // Switch to interview tab
          setActiveTab('interview')
          // Reload sessions and select the new one
          try {
            const sessions = await getInterviewSessions(id!)
            setInterviewSessions(sessions)
            setSelectedSessionId(sessionId)
          } catch (err) {
            console.error('Error reloading sessions:', err)
          }
        }}
        applicationId={id!}
        documents={documents}
        companyName={application?.company || undefined}
      />

      {/* Edit Application Modal */}
      <EditApplicationModal
        isOpen={showEditModal}
        onClose={() => setShowEditModal(false)}
        onSuccess={() => {
          setShowEditModal(false)
          // Reload application data
          const load = async () => {
            try {
              const app = await getApplication(id!)
              setApplication(app)
            } catch (err) {
              console.error("Error reloading application:", err)
            }
          }
          void load()
        }}
        application={application}
      />

      {/* Edit Questions Modal */}
      <EditQuestionsModal
        isOpen={showEditQuestionsModal}
        onClose={() => setShowEditQuestionsModal(false)}
        onSuccess={() => {
          // Reload questions data
          const load = async () => {
            try {
              const qs = await getQuestionsByApplicationId(id!)
              setQuestions(qs)
            } catch (err) {
              console.error("Error reloading questions:", err)
            }
          }
          void load()
        }}
        questions={questions}
        applicationId={application?.id || ""}
      />

      {/* Extract Questions Confirmation Modal */}
      <ConfirmModal
        isOpen={showExtractConfirmModal}
        title="Extract Questions?"
        description="This will replace all existing questions with newly extracted ones from the URL. Continue?"
        confirmText="Extract"
        cancelText="Cancel"
        onConfirm={handleConfirmExtractQuestions}
        onCancel={() => setShowExtractConfirmModal(false)}
        isLoading={extracting}
      />

      {/* Delete Interview Session Confirmation Modal */}
      <ConfirmModal
        isOpen={showDeleteConfirmModal}
        title="Delete Interview Session?"
        description="This will permanently delete this interview session and all associated questions and answers. This action cannot be undone."
        confirmText="Delete"
        cancelText="Cancel"
        onConfirm={async () => {
          if (deletingSessionId) {
            await handleDeleteSession(deletingSessionId)
          }
        }}
        onCancel={() => {
          setShowDeleteConfirmModal(false)
          setDeletingSessionId(null)
        }}
        isLoading={false}
      />

      {/* Interview Report Modal */}
      <InterviewReportModal
        isOpen={!!viewingReportSessionId}
        onClose={() => {
          setViewingReportSessionId(null)
          setReportData(null)
        }}
        reportData={reportData}
        sessionId={viewingReportSessionId || ''}
      />

      {/* Success Message Modal */}
      <AlertModal
        isOpen={!!successMessage}
        title="Success"
        message={successMessage || ""}
        type="success"
        onClose={() => setSuccessMessage(null)}
      />

      <AlertModal
        isOpen={!!aiError}
        title="AI could not finish"
        message={aiError || ""}
        type="error"
        onClose={() => setAiError(null)}
      />

      {/* Document action error */}
      <AlertModal
        isOpen={!!documentActionError}
        title="Document update failed"
        message={documentActionError || ""}
        type="error"
        onClose={() => setDocumentActionError(null)}
      />

      {/* Delete Interview Confirmation Modal */}
      <ConfirmModal
        isOpen={!!sessionToDelete}
        title="Delete Interview Session?"
        description="This will permanently delete this interview session and all associated questions and answers. This action cannot be undone."
        confirmText="Delete"
        cancelText="Cancel"
        onConfirm={handleDeleteInterview}
        onCancel={() => setSessionToDelete(null)}
        isLoading={!!deletingSessionId}
      />

      {/* Regenerate Context Modal */}
      <RegenerateContextModal
        isOpen={showRegenerateModal}
        onClose={() => {
          setShowRegenerateModal(false)
          setPendingRegenerationTarget(null)
        }}
        onConfirm={handleConfirmRegeneration}
        isRegeneratingAll={pendingRegenerationTarget === "all"}
        isLoading={regenerating !== null} // Wait, actually we close modal before regenerating, so this might not be needed for loading state HERE, but good for safety
      />
    </DashboardLayout >
  )
}
