import { createOpenAI } from '@ai-sdk/openai';
import { generateText } from 'ai';
import { supabase } from '@/lib/supabase';
import { triggerEscalationWebhook } from '@/lib/n8n';
import { classifyTicket, shouldEscalate } from '@/lib/classifier';
import { retrieveContext } from '@/lib/retrieval';

const openrouter = createOpenAI({
  baseURL: 'https://openrouter.ai/api/v1',
  apiKey: process.env.OPENROUTER_API_KEY,
});

// Fallback used only when the knowledge base is empty or unreachable
const FALLBACK_KNOWLEDGE = `No knowledge base content is currently available. Let the customer know you are unable to find relevant information and suggest they contact support directly.`;

function buildSystemPrompt(context: string): string {
  const knowledgeSection = context.trim()
    ? `Use the following knowledge base excerpts to answer the customer's question:\n\n${context}`
    : FALLBACK_KNOWLEDGE.trim();

  return `You are a helpful customer support AI assistant.

${knowledgeSection}

Answer based only on the information provided above. If the answer is not covered, say so honestly. If the issue requires manual human intervention (such as account access, billing disputes, or unresolved bugs), indicate that escalation is needed.`;
}

export async function POST(req: Request) {
  try {
    const { messages, conversationId } = await req.json();
    const latestMessage = messages[messages.length - 1].content;
    
    let currentConversationId = conversationId;
    
    // 1. Create conversation if none exists
    if (!currentConversationId) {
        const { data: conv, error: convError } = await supabase
            .from('conversations')
            .insert([{ status: 'open' }])
            .select()
            .single();
            
        if (convError) throw convError;
        currentConversationId = conv.id;
    }

    // 2. Save user message
    await supabase.from('messages').insert([{
        conversation_id: currentConversationId,
        role: 'user',
        content: latestMessage
    }]);

    // 3. Classify and evaluate escalation
    const result = await classifyTicket(latestMessage);

    // 4. Handle Escalation
    if (shouldEscalate(result)) {
        // Mark as escalated
        await supabase
            .from('conversations')
            .update({ status: 'escalated' })
            .eq('id', currentConversationId);
            
        await supabase.from('escalations').insert([{
            conversation_id: currentConversationId,
            reason: 'Escalated by triage classifier',
            classified_category: result.department,
            urgency_score: result.urgencyScore,
            sentiment_score: result.sentimentScore,
            escalation_probability: result.escalationProbability,
            department: result.department,
            used_fallback: result.usedFallback,
        }]);

        // Trigger Webhook
        await triggerEscalationWebhook({
            conversation_id: currentConversationId,
            customer_message: latestMessage,
            classified_category: result.department,
            reason: 'Escalated by triage classifier',
            urgency_score: result.urgencyScore,
            sentiment_score: result.sentimentScore,
            escalation_probability: result.escalationProbability,
            department: result.department,
        });

        const escalationMessage = "I understand this is a complex issue. I have escalated this conversation to our human support team. They will review your request and get back to you shortly.";
        
        await supabase.from('messages').insert([{
            conversation_id: currentConversationId,
            role: 'assistant',
            content: escalationMessage
        }]);

        return Response.json({
            message: escalationMessage,
            conversationId: currentConversationId,
            escalated: true
        });
    }

    // 5. Generate AI Response if no escalation
    const { context, citations } = await retrieveContext(latestMessage);
    const { text: aiResponse } = await generateText({
      model: openrouter('openrouter/auto:free'),
      system: buildSystemPrompt(context),
      messages: messages,
    });

    // Save assistant response
    await supabase.from('messages').insert([{
        conversation_id: currentConversationId,
        role: 'assistant',
        content: aiResponse
    }]);

    // Fire-and-forget: persist triage result without blocking the response
    void (async () => {
        const { error: triageError } = await supabase.from('ticket_triage').insert([{
            conversation_id: currentConversationId,
            department: result.department,
            urgency_score: result.urgencyScore,
            sentiment_score: result.sentimentScore,
            escalation_probability: result.escalationProbability,
            used_fallback: result.usedFallback,
        }]);
        if (triageError) {
            console.error('Failed to insert ticket_triage record:', triageError);
        }
    })();

    return Response.json({
        message: aiResponse,
        citations,
        conversationId: currentConversationId,
        escalated: false
    });

  } catch (error) {
    console.error("Chat API Error:", error);
    return Response.json({ error: 'An error occurred' }, { status: 500 });
  }
}
