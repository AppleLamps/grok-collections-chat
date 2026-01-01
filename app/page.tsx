'use client'

import { ChangeEvent, FormEvent, MouseEvent, useEffect, useRef, useState } from 'react'
import ChatMessage from '@/components/ChatMessage'
import ChatInput from '@/components/ChatInput'
import Sidebar from '@/components/Sidebar'
import { Conversation, Message } from '@/types'
import styles from './page.module.css'

type StoredMessage = Omit<Message, 'timestamp'> & { timestamp: string }
type StoredConversation = Omit<Conversation, 'createdAt' | 'updatedAt' | 'messages'> & {
  createdAt: string
  updatedAt: string
  messages: StoredMessage[]
}

interface UserSettings {
  apiKey: string
  collectionId: string
  systemPrompt: string
}

const CONVERSATIONS_STORAGE_KEY = 'grok-epp:conversations:v1'
const SETTINGS_STORAGE_KEY = 'grok-epp:user-settings:v1'
const DEFAULT_SYSTEM_PROMPT = `You are a meticulous research assistant with access to a curated document collection. Carefully read every user request, search the collection for the most relevant materials, and provide balanced, evidence-based answers in clear prose. Highlight important context, note unresolved questions, and avoid speculation.`
const DEFAULT_SETTINGS: UserSettings = {
  apiKey: '',
  collectionId: '',
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
}

function normalizeSettings(raw: unknown): UserSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS }
  const candidate = raw as Partial<UserSettings>
  return {
    apiKey: typeof candidate.apiKey === 'string' ? candidate.apiKey : '',
    collectionId: typeof candidate.collectionId === 'string' ? candidate.collectionId : '',
    systemPrompt:
      typeof candidate.systemPrompt === 'string' && candidate.systemPrompt.trim()
        ? candidate.systemPrompt
        : DEFAULT_SYSTEM_PROMPT,
  }
}

function shouldPersistSettings(settings: UserSettings): boolean {
  return (
    Boolean(settings.apiKey.trim()) ||
    Boolean(settings.collectionId.trim()) ||
    settings.systemPrompt.trim() !== DEFAULT_SYSTEM_PROMPT
  )
}

function createConversationId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function deriveConversationTitle(firstUserMessage: string): string {
  const oneLine = firstUserMessage.replace(/\s+/g, ' ').trim()
  if (!oneLine) return 'New chat'
  return oneLine.length > 48 ? `${oneLine.slice(0, 48)}…` : oneLine
}

function sortConversationsByMostRecent(conversations: Conversation[]): Conversation[] {
  return [...conversations].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
}

function toStoredConversation(conversation: Conversation): StoredConversation {
  return {
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
    messages: conversation.messages
      // Never persist transient UI placeholders.
      .filter((m) => !m.isLoading)
      .map((m) => ({
        ...m,
        timestamp: m.timestamp.toISOString(),
      })),
  }
}

function fromStoredConversation(raw: StoredConversation): Conversation | null {
  if (!raw || typeof raw !== 'object') return null
  if (typeof raw.id !== 'string') return null

  const createdAt = new Date(raw.createdAt)
  const updatedAt = new Date(raw.updatedAt)
  if (Number.isNaN(createdAt.getTime()) || Number.isNaN(updatedAt.getTime())) return null

  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title : 'New chat'
  const messages: Message[] = Array.isArray(raw.messages)
    ? raw.messages
      .map((m): Message | null => {
        if (!m || typeof m !== 'object') return null
        if (typeof m.id !== 'string') return null
        if (m.role !== 'user' && m.role !== 'assistant') return null
        if (typeof m.content !== 'string') return null
        if (typeof m.timestamp !== 'string') return null
        const timestamp = new Date(m.timestamp)
        if (Number.isNaN(timestamp.getTime())) return null

        const citations = Array.isArray(m.citations)
          ? m.citations.filter((c): c is string => typeof c === 'string')
          : undefined

        return {
          id: m.id,
          role: m.role,
          content: m.content,
          citations,
          timestamp,
          isError: m.isError ? true : undefined,
        }
      })
      .filter((m): m is Message => m !== null)
    : []

  return {
    id: raw.id,
    title,
    createdAt,
    updatedAt,
    messages,
  }
}

function createEmptyConversation(): Conversation {
  const now = new Date()
  return {
    id: createConversationId(),
    title: 'New chat',
    createdAt: now,
    updatedAt: now,
    messages: [],
  }
}

export default function Home() {
  // Important: keep initial render deterministic for SSR/hydration.
  // We initialize from localStorage in a mount effect.
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isSidebarOpen, setIsSidebarOpen] = useState(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const [hasHydrated, setHasHydrated] = useState(false)
  const [settings, setSettings] = useState<UserSettings>({ ...DEFAULT_SETTINGS })
  const [pendingSettings, setPendingSettings] = useState<UserSettings>({ ...DEFAULT_SETTINGS })
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const [settingsHydrated, setSettingsHydrated] = useState(false)
  const [isPromptOpen, setIsPromptOpen] = useState(false)
  const [pendingPrompt, setPendingPrompt] = useState(DEFAULT_SYSTEM_PROMPT)

  const activeConversation = conversations.find((c) => c.id === activeConversationId) ?? null
  const messages = activeConversation?.messages ?? []
  const trimmedApiKey = settings.apiKey.trim()
  const trimmedCollectionId = settings.collectionId.trim()
  const trimmedSystemPrompt = settings.systemPrompt.trim() || DEFAULT_SYSTEM_PROMPT
  const hasCompleteSettings = Boolean(trimmedApiKey && trimmedCollectionId)
  const pendingTrimmedApiKey = pendingSettings.apiKey.trim()
  const pendingTrimmedCollectionId = pendingSettings.collectionId.trim()
  const canSaveSettings = Boolean(pendingTrimmedApiKey && pendingTrimmedCollectionId)
  const canSendMessages = hasCompleteSettings && !isLoading
  const shouldShowSettingsBanner = settingsHydrated && !hasCompleteSettings

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }

  useEffect(() => {
    scrollToBottom()
  }, [activeConversationId, messages.length])

  useEffect(() => {
    try {
      const raw = localStorage.getItem(CONVERSATIONS_STORAGE_KEY)
      if (!raw) throw new Error('no conversations stored')

      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) throw new Error('invalid stored conversations')

      const restored = parsed
        .map((c) => fromStoredConversation(c as StoredConversation))
        .filter((c): c is Conversation => c !== null)

      if (restored.length === 0) throw new Error('no valid conversations restored')

      const sorted = sortConversationsByMostRecent(restored)
      setConversations(sorted)
      setActiveConversationId(sorted[0]?.id ?? null)
      setHasHydrated(true)
    } catch {
      const initial = createEmptyConversation()
      setConversations([initial])
      setActiveConversationId(initial.id)
      setHasHydrated(true)
    }
  }, [])

  useEffect(() => {
    if (!hasHydrated) return
    try {
      const stored = conversations.map(toStoredConversation)
      localStorage.setItem(CONVERSATIONS_STORAGE_KEY, JSON.stringify(stored))
    } catch (error: unknown) {
      console.warn('Failed to persist conversations:', error)
    }
  }, [conversations, hasHydrated])

  useEffect(() => {
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY)
      if (raw) {
        const parsed = normalizeSettings(JSON.parse(raw))
        setSettings(parsed)
        setPendingSettings(parsed)
        setPendingPrompt(parsed.systemPrompt)
      }
    } catch (error: unknown) {
      console.warn('Failed to restore settings:', error)
    } finally {
      setSettingsHydrated(true)
    }
  }, [])

  useEffect(() => {
    if (!settingsHydrated) return
    try {
      if (shouldPersistSettings(settings)) {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
      } else {
        localStorage.removeItem(SETTINGS_STORAGE_KEY)
      }
    } catch (error: unknown) {
      console.warn('Failed to persist settings:', error)
    }
  }, [settings, settingsHydrated])

  useEffect(() => {
    if (isSettingsOpen) {
      setPendingSettings(settings)
    }
  }, [isSettingsOpen, settings])

  useEffect(() => {
    if (isPromptOpen) {
      setPendingPrompt(settings.systemPrompt)
    }
  }, [isPromptOpen, settings.systemPrompt])

  const handleNewConversation = () => {
    const next = createEmptyConversation()
    setConversations((prev) => [next, ...prev])
    setActiveConversationId(next.id)
  }

  const handleSelectConversation = (conversationId: string) => {
    setActiveConversationId(conversationId)
    setIsSidebarOpen(false)
  }

  const handleClearActiveChat = () => {
    if (!activeConversationId) return
    const now = new Date()
    setConversations((prev) =>
      sortConversationsByMostRecent(
        prev.map((c) =>
          c.id === activeConversationId
            ? {
              ...c,
              title: 'New chat',
              messages: [],
              updatedAt: now,
            }
            : c,
        ),
      ),
    )
  }

  const handleClearAllConversations = () => {
    const initial = createEmptyConversation()
    setConversations([initial])
    setActiveConversationId(initial.id)
  }

  const handleDeleteConversation = (conversationId: string) => {
    setConversations((prev) => {
      const filtered = prev.filter((c) => c.id !== conversationId)
      if (filtered.length === 0) {
        const initial = createEmptyConversation()
        setActiveConversationId(initial.id)
        return [initial]
      }
      if (activeConversationId === conversationId) {
        setActiveConversationId(filtered[0].id)
      }
      return filtered
    })
  }

  const handleOpenSettings = () => {
    setPendingSettings(settings)
    setIsSettingsOpen(true)
  }

  const handleCloseSettings = (event?: MouseEvent<HTMLButtonElement | HTMLDivElement>) => {
    event?.stopPropagation()
    setIsSettingsOpen(false)
  }

  const handleSettingsInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const { name, value } = event.target
    setPendingSettings((prev) => ({
      ...prev,
      [name]: value,
    }))
  }

  const handleSaveSettings = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSettings((prev) => ({
      ...prev,
      apiKey: pendingTrimmedApiKey,
      collectionId: pendingTrimmedCollectionId,
    }))
    setIsSettingsOpen(false)
  }

  const handleClearSettings = () => {
    setPendingSettings({ ...DEFAULT_SETTINGS })
    setPendingPrompt(DEFAULT_SYSTEM_PROMPT)
    setSettings({ ...DEFAULT_SETTINGS })
    setIsSettingsOpen(false)
  }

  const handleOpenPrompt = () => {
    setPendingPrompt(settings.systemPrompt)
    setIsPromptOpen(true)
  }

  const handleClosePrompt = (event?: MouseEvent<HTMLButtonElement | HTMLDivElement>) => {
    event?.stopPropagation()
    setIsPromptOpen(false)
  }

  const handlePromptChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    setPendingPrompt(event.target.value)
  }

  const handlePromptReset = () => {
    setPendingPrompt(DEFAULT_SYSTEM_PROMPT)
  }

  const handleSavePrompt = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const nextPrompt = pendingPrompt.trim() || DEFAULT_SYSTEM_PROMPT
    setSettings((prev) => ({
      ...prev,
      systemPrompt: nextPrompt,
    }))
    setIsPromptOpen(false)
  }

  const handleSendMessage = async (content: string) => {
    if (!content.trim() || isLoading) return
    if (!hasCompleteSettings) {
      setIsSettingsOpen(true)
      return
    }
    if (!activeConversationId) return

    const userMessage: Message = {
      id: Date.now().toString(),
      role: 'user',
      content,
      timestamp: new Date(),
    }

    const loadingMessage: Message = {
      id: (Date.now() + 1).toString(),
      role: 'assistant',
      content: '',
      timestamp: new Date(),
      isLoading: true,
    }

    const conversationId = activeConversationId
    const baseMessages = activeConversation?.messages ?? []
    const requestMessages = [...baseMessages, userMessage]
      .filter((m) => !m.isLoading)
      .map((m) => ({ role: m.role, content: m.content }))

    setIsLoading(true)
    setConversations((prev) => {
      const now = new Date()
      const next = prev.map((c) => {
        if (c.id !== conversationId) return c
        const hasAnyUserMessages = c.messages.some((m) => m.role === 'user' && !m.isLoading)
        const title =
          c.title === 'New chat' && !hasAnyUserMessages ? deriveConversationTitle(content) : c.title
        return {
          ...c,
          title,
          updatedAt: now,
          messages: [...c.messages, userMessage, loadingMessage],
        }
      })
      return sortConversationsByMostRecent(next)
    })

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages: requestMessages,
          apiKey: trimmedApiKey,
          collectionId: trimmedCollectionId,
          systemPrompt: trimmedSystemPrompt,
        }),
      })

      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(errorData.error || 'Failed to get response')
      }

      const data = await response.json()

      const assistantMessage: Message = {
        id: loadingMessage.id,
        role: 'assistant',
        content: data.content,
        citations: data.citations,
        timestamp: new Date(),
      }

      setConversations((prev) => {
        const now = new Date()
        const next = prev.map((c) => {
          if (c.id !== conversationId) return c
          return {
            ...c,
            updatedAt: now,
            messages: c.messages.map((m) => (m.id === loadingMessage.id ? assistantMessage : m)),
          }
        })
        return sortConversationsByMostRecent(next)
      })
    } catch (error: unknown) {
      console.error('Error:', error)
      const errorMessageText =
        error instanceof Error ? error.message : 'Unknown error. Please try again.'
      const errorMessage: Message = {
        id: loadingMessage.id,
        role: 'assistant',
        content: `Sorry, I encountered an error: ${errorMessageText}`,
        timestamp: new Date(),
        isError: true,
      }
      setConversations((prev) => {
        const now = new Date()
        const next = prev.map((c) => {
          if (c.id !== conversationId) return c
          return {
            ...c,
            updatedAt: now,
            messages: c.messages.map((m) => (m.id === loadingMessage.id ? errorMessage : m)),
          }
        })
        return sortConversationsByMostRecent(next)
      })
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <div className={styles.shell}>
      {isSidebarOpen && (
        <div
          className={styles.sidebarOverlay}
          onClick={() => setIsSidebarOpen(false)}
          aria-hidden="true"
        />
      )}
      <Sidebar
        conversations={conversations}
        activeConversationId={activeConversationId}
        onSelectConversation={handleSelectConversation}
        onNewConversation={handleNewConversation}
        onClearAllConversations={handleClearAllConversations}
        onDeleteConversation={handleDeleteConversation}
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
      />

      <main className={styles.main}>
        <header className={styles.header}>
          <div className={styles.headerRow}>
            <button
              type="button"
              className={styles.menuButton}
              onClick={() => setIsSidebarOpen(true)}
              aria-label="Open menu"
            >
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 12h18M3 6h18M3 18h18" />
              </svg>
            </button>
            <div className={styles.headerContent}>
              <div className={styles.headerBadge}>AI-powered search</div>
              <h1 className={styles.title}>Grok Collections Chat</h1>
              <p className={styles.subtitle}>
                Search and chat with your document collections
              </p>
            </div>

            <div className={styles.headerActions}>
              <button
                type="button"
                className={styles.secondaryAction}
                onClick={handleNewConversation}
                aria-label="Start a new chat"
              >
                New
              </button>
              <button
                type="button"
                className={styles.dangerAction}
                onClick={handleClearActiveChat}
                disabled={messages.length === 0 || isLoading}
                aria-label="Clear chat history"
              >
                Clear
              </button>
              <button
                type="button"
                className={styles.promptAction}
                onClick={handleOpenPrompt}
                aria-label="Edit system prompt"
              >
                System prompt
              </button>
              <button
                type="button"
                className={styles.settingsAction}
                onClick={handleOpenSettings}
                aria-label="Configure API key and collection"
              >
                {hasCompleteSettings ? 'Settings' : 'Add API Key'}
              </button>
            </div>
          </div>
        </header>

        {shouldShowSettingsBanner && (
          <div className={styles.settingsBanner} role="alert">
            <div className={styles.settingsBannerContent}>
              <div>
                <p className={styles.settingsBannerTitle}>Add your xAI API key & collection ID</p>
                <p className={styles.settingsBannerText}>
                  These values are stored only in your browser so you can use your own Grok collections.
                </p>
              </div>
              <div className={styles.settingsBannerActions}>
                <button type="button" onClick={handleOpenSettings} className={styles.settingsBannerButton}>
                  Open settings
                </button>
              </div>
            </div>
          </div>
        )}

        <div className={styles.messagesContainer}>
          <div className={styles.messages}>
            {messages.length === 0 && (
              <div className={styles.emptyState}>
                <div className={styles.emptyIcon}>
                  <svg
                    width="48"
                    height="48"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z"
                    />
                  </svg>
                </div>
                <h2 className={styles.emptyTitle}>Start a Conversation</h2>
                <p className={styles.emptyText}>
                  Ask questions about your collection. The AI will search through your
                  documents to provide detailed, cited answers.
                </p>
                <div className={styles.emptyPills}>
                  <span className={styles.emptyPill}>Semantic search</span>
                  <span className={styles.emptyPill}>Source citations</span>
                  <span className={styles.emptyPill}>AI summaries</span>
                </div>
                <div className={styles.suggestedPrompts}>
                  <button
                    onClick={() => handleSendMessage('What documents are in this collection?')}
                    className={styles.promptButton}
                  >
                    What documents are in this collection?
                  </button>
                  <button
                    onClick={() => handleSendMessage('Summarize the main topics covered')}
                    className={styles.promptButton}
                  >
                    Summarize the main topics covered
                  </button>
                  <button
                    onClick={() => handleSendMessage('Find information about specific topics')}
                    className={styles.promptButton}
                  >
                    Find information about specific topics
                  </button>
                </div>
              </div>
            )}

            {messages.map((message) => (
              <ChatMessage key={message.id} message={message} />
            ))}

            <div ref={messagesEndRef} />
          </div>
        </div>

        <div className={styles.inputContainer}>
          <div className={styles.inputWrapper}>
            <ChatInput
              onSend={handleSendMessage}
              disabled={!canSendMessages}
              placeholder={
                hasCompleteSettings
                  ? 'Ask about your collection...'
                  : 'Add your xAI API key and collection ID to start chatting'
              }
            />
            {!hasCompleteSettings && (
              <p className={styles.inputHint}>
                You need to add your API key and collection ID before sending messages.
              </p>
            )}
          </div>
        </div>
      </main>

      {isSettingsOpen && (
        <div
          className={styles.settingsModalOverlay}
          role="dialog"
          aria-modal="true"
          onClick={handleCloseSettings}
        >
          <div
            className={styles.settingsModal}
            onClick={(event) => event.stopPropagation()}
          >
            <div className={styles.settingsModalHeader}>
              <div>
                <p className={styles.settingsModalLabel}>Private Settings</p>
                <h2 className={styles.settingsModalTitle}>Use your own xAI credentials</h2>
                <p className={styles.settingsModalDescription}>
                  Keys are saved to localStorage in your browser only. They are never sent to our server.
                </p>
              </div>
              <button
                type="button"
                className={styles.settingsModalClose}
                onClick={handleCloseSettings}
                aria-label="Close settings"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            <form className={styles.settingsForm} onSubmit={handleSaveSettings}>
              <label className={styles.settingsField}>
                <span className={styles.settingsFieldLabel}>xAI API Key</span>
                <input
                  type="password"
                  name="apiKey"
                  value={pendingSettings.apiKey}
                  onChange={handleSettingsInputChange}
                  placeholder="e.g. xai-..."
                  autoComplete="off"
                />
              </label>

              <label className={styles.settingsField}>
                <span className={styles.settingsFieldLabel}>Collection ID</span>
                <input
                  type="text"
                  name="collectionId"
                  value={pendingSettings.collectionId}
                  onChange={handleSettingsInputChange}
                  placeholder="collection_xxx"
                  autoComplete="off"
                />
              </label>

              <div className={styles.settingsModalActions}>
                <button type="submit" className={styles.settingsPrimaryAction} disabled={!canSaveSettings}>
                  Save & close
                </button>
                <button type="button" className={styles.settingsTertiaryAction} onClick={handleClearSettings}>
                  Clear saved keys
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isPromptOpen && (
        <div
          className={styles.promptModalOverlay}
          role="dialog"
          aria-modal="true"
          onClick={handleClosePrompt}
        >
          <div className={styles.promptModal} onClick={(event) => event.stopPropagation()}>
            <div className={styles.promptModalHeader}>
              <div>
                <p className={styles.promptModalLabel}>System Prompt</p>
                <h2 className={styles.promptModalTitle}>Guide Grok’s research style</h2>
                <p className={styles.promptModalDescription}>
                  Provide a generic instruction that works across collections. This text is prepended to every chat.
                </p>
              </div>
              <button
                type="button"
                className={styles.promptModalClose}
                onClick={handleClosePrompt}
                aria-label="Close system prompt editor"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            <form className={styles.promptForm} onSubmit={handleSavePrompt}>
              <label className={styles.promptField}>
                <span className={styles.promptFieldLabel}>Prompt text</span>
                <textarea
                  value={pendingPrompt}
                  onChange={handlePromptChange}
                  rows={10}
                  className={styles.promptTextarea}
                  placeholder="Explain how Grok should analyze the collection..."
                />
              </label>
              <div className={styles.promptActions}>
                <button type="submit" className={styles.promptPrimaryAction}>
                  Save prompt
                </button>
                <button type="button" className={styles.promptSecondaryAction} onClick={handlePromptReset}>
                  Reset to default
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

