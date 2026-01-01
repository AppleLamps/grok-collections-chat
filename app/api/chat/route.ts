import { NextRequest, NextResponse } from 'next/server'

const DEFAULT_COLLECTION_ID =
  process.env.COLLECTION_ID ?? 'collection_8b792b21-5c87-47c6-901b-0395a6589e33'
const DEFAULT_SYSTEM_PROMPT =
  process.env.SYSTEM_PROMPT ??
  `You are a meticulous research assistant with access to a curated document collection. Carefully read every user request, search the collection for the most relevant materials, and provide balanced, evidence-based answers in clear prose. Highlight important context, note unresolved questions, and avoid speculation.`

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()

    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request payload' }, { status: 400 })
    }

    const {
      messages,
      apiKey: providedApiKey,
      collectionId: providedCollectionId,
      systemPrompt: providedSystemPrompt,
    } = body

    if (!Array.isArray(messages)) {
      return NextResponse.json({ error: 'messages must be an array' }, { status: 400 })
    }

    const apiKey =
      (typeof providedApiKey === 'string' && providedApiKey.trim()) || process.env.XAI_API_KEY
    if (!apiKey) {
      return NextResponse.json(
        { error: 'No xAI API key provided. Add one in Settings.' },
        { status: 400 }
      )
    }

    const collectionId =
      (typeof providedCollectionId === 'string' && providedCollectionId.trim()) ||
      DEFAULT_COLLECTION_ID
    if (!collectionId) {
      return NextResponse.json(
        { error: 'No collection ID provided. Add one in Settings.' },
        { status: 400 }
      )
    }

    const systemPromptContent =
      (typeof providedSystemPrompt === 'string' && providedSystemPrompt.trim()) ||
      DEFAULT_SYSTEM_PROMPT

    const systemPrompt = {
      role: 'system',
      content: systemPromptContent,
    }

    // Prepend system prompt to messages
    const messagesWithSystem = [systemPrompt, ...messages.map((msg: any) => ({
      role: msg.role,
      content: msg.content,
    }))]

    // Use the Responses API with file_search tool
    const response = await fetch('https://api.x.ai/v1/responses', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'grok-4-1-fast',
        input: messagesWithSystem,
        tools: [
          {
            type: 'file_search',
            vector_store_ids: [collectionId],
            max_num_results: 75,
          },
        ],
      }),
    })

    if (!response.ok) {
      const errorData = await response.text()
      console.error('xAI API error:', errorData)
      return NextResponse.json(
        { error: `xAI API error: ${response.status} - ${errorData}` },
        { status: response.status }
      )
    }

    const data = await response.json()
    console.log('xAI Response:', JSON.stringify(data, null, 2))

    // Extract content and citations from Responses API format
    let content = ''
    const citations: string[] = []

    // Responses API returns { output: [...messages], usage: {...} }
    if (data.output && Array.isArray(data.output)) {
      // Find the last assistant message
      const assistantMessages = data.output.filter((msg: any) => msg.role === 'assistant')

      if (assistantMessages.length > 0) {
        const lastMessage = assistantMessages[assistantMessages.length - 1]

        // Extract content
        if (typeof lastMessage.content === 'string') {
          content = lastMessage.content
        } else if (Array.isArray(lastMessage.content)) {
          // Handle content array format
          content = lastMessage.content
            .map((item: any) => {
              if (typeof item === 'string') return item
              // Handle both 'text' and 'output_text' types
              if ((item.type === 'text' || item.type === 'output_text') && item.text) {
                return item.text
              }
              return ''
            })
            .filter(Boolean)
            .join('\n')
        }

        // Extract citations from annotations
        if (lastMessage.annotations && Array.isArray(lastMessage.annotations)) {
          lastMessage.annotations.forEach((annotation: any) => {
            if (annotation.type === 'file_citation' && annotation.file_citation) {
              const fileName = annotation.file_citation.file_name || annotation.file_citation.file_id
              if (fileName) citations.push(fileName)
            }
          })
        }
      }
    } else if (data.content) {
      // Fallback for other formats
      content = data.content
    } else if (data.choices && data.choices[0]) {
      content = data.choices[0].message?.content || ''
    }

    return NextResponse.json({
      content: content || 'No response generated',
      citations: [...new Set(citations)], // Remove duplicates
    })
  } catch (error: any) {
    console.error('Chat API error:', error)
    return NextResponse.json(
      {
        error: error.message || 'An error occurred while processing your request',
      },
      { status: 500 }
    )
  }
}

