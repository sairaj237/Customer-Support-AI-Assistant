"use client";

import ReactMarkdown from "react-markdown";

import { useState, useRef, useEffect } from "react";
import { Send, Bot, User, AlertCircle, RefreshCw, ExternalLink } from "lucide-react";

interface Citation {
  title: string;
  urls: string[];
}

type Message = {
  role: "user" | "assistant";
  content: string;
  citations?: Citation[];
};

export default function Home() {
  const [messages, setMessages] = useState<Message[]>([
    { role: "assistant", content: "Hi! How can I help you today?" },
  ]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [isEscalated, setIsEscalated] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading || isEscalated) return;

    const userMessage: Message = { role: "user", content: input };
    const newMessages = [...messages, userMessage];
    setMessages(newMessages);
    setInput("");
    setIsLoading(true);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: newMessages,
          conversationId,
        }),
      });

      const data = await response.json();

      if (data.conversationId && !conversationId) {
        setConversationId(data.conversationId);
      }

      if (data.escalated) {
        setIsEscalated(true);
      }

      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: data.message,
          citations: data.citations ?? [],
        },
      ]);
    } catch (error) {
      console.error("Error sending message:", error);
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Sorry, I encountered an error. Please try again later." },
      ]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleReset = () => {
    setMessages([{ role: "assistant", content: "Hi! How can I help you today?" }]);
    setConversationId(null);
    setIsEscalated(false);
  };

  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-4 bg-gray-50">
      <div className="w-full max-w-2xl bg-white rounded-2xl shadow-xl overflow-hidden flex flex-col h-[80vh]">

        {/* Header */}
        <div className="bg-blue-600 p-4 text-white flex justify-between items-center shadow-md z-10">
          <div>
            <h1 className="font-bold text-lg flex items-center gap-2">
              <Bot className="w-6 h-6" />
              Support Assistant
            </h1>
            <p className="text-blue-200 text-sm">AI Assistant with Human Handoff</p>
          </div>
          <button
            onClick={handleReset}
            className="p-2 hover:bg-blue-700 rounded-full transition-colors flex items-center gap-2 text-sm"
            title="Start new conversation"
          >
            <RefreshCw className="w-4 h-4" /> Reset
          </button>
        </div>

        {/* Chat Area */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-slate-50">
          {messages.map((m, index) => (
            <div
              key={index}
              className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div className="flex flex-col gap-1 max-w-[80%]">
                <div
                  className={`rounded-2xl px-4 py-3 ${
                    m.role === "user"
                      ? "bg-blue-600 text-white rounded-tr-sm"
                      : "bg-white border border-gray-200 text-gray-800 rounded-tl-sm shadow-sm"
                  }`}
                >
                  <div className="flex items-center gap-2 mb-1 opacity-70">
                    {m.role === "user" ? <User className="w-3 h-3" /> : <Bot className="w-3 h-3" />}
                    <span className="text-xs font-medium uppercase tracking-wider">
                      {m.role}
                    </span>
                  </div>
                  <ReactMarkdown
                    components={{
                      p: ({ children }) => <p className="text-sm leading-relaxed mb-2 last:mb-0">{children}</p>,
                      strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
                      ol: ({ children }) => <ol className="list-decimal list-outside pl-4 text-sm space-y-1 mb-2">{children}</ol>,
                      ul: ({ children }) => <ul className="list-disc list-outside pl-4 text-sm space-y-1 mb-2">{children}</ul>,
                      li: ({ children }) => <li className="leading-relaxed">{children}</li>,
                      a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer" className="underline hover:opacity-80">{children}</a>,
                    }}
                  >
                    {m.content}
                  </ReactMarkdown>
                </div>

                {/* Citations */}
                {m.role === "assistant" &&
                  m.citations &&
                  m.citations.some((c) => c.urls.length > 0) && (
                    <div className="bg-blue-50 border border-blue-100 rounded-xl px-3 py-2 text-xs text-blue-700 space-y-1">
                      <p className="font-semibold text-blue-500 uppercase tracking-wide text-[10px]">Sources</p>
                      {m.citations.flatMap((c) =>
                        c.urls.map((url, i) => (
                          <a
                            key={`${c.title}-${i}`}
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-1 hover:text-blue-900 hover:underline break-all"
                          >
                            <ExternalLink className="w-3 h-3 flex-shrink-0" />
                            {url}
                          </a>
                        ))
                      )}
                    </div>
                  )}
              </div>
            </div>
          ))}

          {isLoading && (
            <div className="flex justify-start">
              <div className="bg-white border border-gray-200 rounded-2xl rounded-tl-sm px-4 py-3 shadow-sm">
                <div className="flex gap-1">
                  <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" />
                  <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: "0.2s" }} />
                  <div className="w-2 h-2 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: "0.4s" }} />
                </div>
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Escalation Banner */}
        {isEscalated && (
          <div className="bg-amber-100 border-t border-amber-200 p-3 flex items-center gap-2 text-amber-800 text-sm">
            <AlertCircle className="w-5 h-5 flex-shrink-0" />
            <p>This conversation has been escalated. A human agent will respond via email shortly. You cannot send further messages to the AI.</p>
          </div>
        )}

        {/* Input Area */}
        <div className="p-4 bg-white border-t border-gray-100">
          <form onSubmit={handleSubmit} className="flex gap-2">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={isEscalated ? "Conversation ended." : "Type your message..."}
              disabled={isLoading || isEscalated}
              className="flex-1 rounded-xl border border-gray-300 px-4 py-3 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 disabled:bg-gray-50 transition-shadow"
            />
            <button
              type="submit"
              disabled={isLoading || isEscalated || !input.trim()}
              className="bg-blue-600 text-white rounded-xl px-5 py-3 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <Send className="w-5 h-5" />
            </button>
          </form>
        </div>

      </div>
    </main>
  );
}
