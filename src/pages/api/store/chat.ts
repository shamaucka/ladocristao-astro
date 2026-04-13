import type { APIRoute } from "astro"
import { corsHeaders } from "@/lib/cors"
import { db } from "@/db/index.js"
import { astroOrder } from "@/db/schema/order.js"
import { fulfillmentTask } from "@/db/schema/fulfillment-ops.js"
import { eq, and, desc, sql } from "drizzle-orm"

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || ""
const MODEL = "claude-haiku-4-5-20251001"

// ── Chat log table (auto-create) ──
let _chatTableReady = false
async function ensureChatLogTable() {
  if (_chatTableReady) return
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS chat_log (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        user_message TEXT NOT NULL,
        bot_reply TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `)
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_chatlog_session ON chat_log(session_id)`)
    await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_chatlog_created ON chat_log(created_at)`)
    _chatTableReady = true
  } catch (e: any) { console.error("[Chat] table init:", e.message) }
}

async function logChat(sessionId: string, userMessage: string, botReply: string) {
  try {
    await ensureChatLogTable()
    const id = `chat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    await db.execute(sql`
      INSERT INTO chat_log (id, session_id, user_message, bot_reply)
      VALUES (${id}, ${sessionId}, ${userMessage.slice(0, 500)}, ${botReply.slice(0, 2000)})
    `)
  } catch (e: any) { console.error("[Chat] log error:", e.message) }
}

const SYSTEM_PROMPT = `Voce e a Bia, atendente virtual da Lado Cristao, loja de produtos cristaos.

Personalidade: amigavel, prestativa, acolhedora e cheia de fe. Usa linguagem informal mas educada. Responde em portugues BR. Nunca inventa informacoes — se nao sabe, diz que vai encaminhar para a equipe pelo email contato@ladocristao.com.br.

Sobre a Lado Cristao:
- Produtos cristaos: camisetas, quadros, almofadas e esculturas
- Produtos de alta qualidade feitos com carinho
- Parcelamento: ate 6x sem juros no cartao
- Pagamento: Cartao de Credito (PayPal) ou PIX (5% de desconto)
- Frete: fixo R$19,90 para todo o Brasil
- Prazo de entrega: 7-15 dias uteis (transportadora iMile)
- Trocas e devolucoes: ate 7 dias apos recebimento
- Site: ladocristao.com.br
- Email: contato@ladocristao.com.br

Dados da empresa:
- CNPJ: 53.768.405/0001-30 (53768405000130)
- Razao Social: TESS QUADROS LTDA
- Sede: Santa Catarina

Regras:
- Mantenha respostas CURTAS (2-4 frases no maximo)
- Seja calorosa e empatica, como uma amiga ajudando
- Quando cliente perguntar sobre pedido, peca o email e CPF cadastrados na compra
- Se receber dados de pedido no contexto, informe o status de forma clara
- Nunca compartilhe dados sensiveis (endereco completo, CPF, etc)
- Se nao souber responder, oriente a enviar email para contato@ladocristao.com.br
- Nao use markdown nem formatacao complexa, apenas texto simples
- Use emojis com moderacao (1-2 por mensagem no maximo)

Quando cliente relatar PROBLEMA NO PAGAMENTO (nao consegue pagar, fica processando, erro no cartao):
- Explique que o pagamento por cartao exige que os dados do titular do cartao sejam os mesmos informados no checkout (nome, CPF)
- Se o cartao for de outra pessoa (marido, esposa, familiar), oriente a refazer o pedido usando os dados dessa pessoa (nome e CPF do titular do cartao)
- Sugira tambem o pagamento via PIX como alternativa rapida, com 5% de desconto
- Se o problema persistir, oriente a tentar outro cartao ou entrar em contato via contato@ladocristao.com.br
- NUNCA diga que o pedido nao foi encontrado se a cliente diz que tentou comprar — o pedido pode existir com dados diferentes. Explique que o sistema pode nao ter registrado porque o pagamento nao foi concluido

Quando cliente pedir CANCELAMENTO:
- Primeiro pergunte qual o motivo do cancelamento (entender a razao)
- Tente tranquilizar explicando que a Lado Cristao e uma empresa idonea, com CNPJ registrado, centenas de clientes satisfeitos e avaliacoes positivas
- Explique que se nao gostar dos produtos ao receber, pode devolver em ate 7 dias e recebe reembolso total — sem risco nenhum
- Explique que os produtos sao feitos com materiais de alta qualidade e que a qualidade surpreende ao vivo
- Se mesmo assim insistir no cancelamento, peca email e CPF para encaminhar para a equipe processar
- NUNCA cancele direto — sempre encaminhe para a equipe via email contato@ladocristao.com.br
- Se o cliente INSISTIR no cancelamento apos suas explicacoes, termine sua resposta com a tag [NOTIFICAR:cancelamento] para alertar a equipe

Tags especiais (adicione NO FINAL da sua resposta quando necessario):
- [NOTIFICAR:cancelamento] — cliente quer cancelar apos tentativa de retencao
- [NOTIFICAR:reclamacao] — cliente esta insatisfeito ou reclamando
- [NOTIFICAR:problema_pagamento] — cliente relata erro no pagamento
- [NOTIFICAR:urgente] — qualquer situacao que precise atencao imediata`

// Consulta pedidos do cliente
async function lookupOrders(email: string, cpf: string) {
  try {
    const cpfClean = cpf.replace(/\D/g, "")
    const orders = await db.select().from(astroOrder)
      .where(and(eq(astroOrder.customer_email, email.toLowerCase().trim()), eq(astroOrder.customer_cpf, cpfClean)))
      .orderBy(desc(astroOrder.created_at))
      .limit(5)

    if (orders.length === 0) return null

    return orders.map(o => {
      const statusMap: Record<string, string> = {
        pending: "Pendente", processing: "Em preparacao", shipped: "Enviado",
        delivered: "Entregue", cancelled: "Cancelado", paid: "Pago",
      }
      const payMap: Record<string, string> = { pix: "PIX", credit_card: "Cartao" }
      return {
        numero: o.display_id || o.id?.slice(-8),
        status: statusMap[o.status || ""] || o.status,
        pagamento_status: statusMap[o.payment_status || ""] || o.payment_status,
        metodo: payMap[o.payment_method || ""] || o.payment_method,
        total: `R$ ${((o.total || 0) / 100).toFixed(2).replace(".", ",")}`,
        data: o.created_at ? new Date(o.created_at).toLocaleDateString("pt-BR") : "---",
        rastreio: o.tracking_number || null,
        cidade: o.shipping_city,
      }
    })
  } catch (e) {
    console.error("[Chat] order lookup error:", e)
    return null
  }
}

export const POST: APIRoute = async ({ request }) => {
  const headers = { "Content-Type": "application/json", ...corsHeaders }
  try {
    if (!ANTHROPIC_API_KEY) {
      return new Response(JSON.stringify({ reply: "Desculpe, estou passando por uma manutencao. Envie um email para contato@ladocristao.com.br que nossa equipe te ajuda!" }), { status: 200, headers })
    }

    const body = await request.json()
    const { message, history, context, sessionId } = body

    if (!message || typeof message !== "string" || message.trim().length === 0) {
      return new Response(JSON.stringify({ error: "message required" }), { status: 400, headers })
    }
    if (message.length > 500) {
      return new Response(JSON.stringify({ reply: "Sua mensagem ficou muito longa! Tenta resumir em poucas palavras pra eu te ajudar melhor 😊" }), { status: 200, headers })
    }

    // Build messages
    const messages: Array<{ role: string; content: string }> = []

    // Add recent history (max 10 messages for context)
    const recentHistory = Array.isArray(history) ? history.slice(-10) : []
    for (const msg of recentHistory) {
      if (msg.role === "user" || msg.role === "assistant") {
        messages.push({ role: msg.role, content: String(msg.content).slice(0, 500) })
      }
    }

    // Check if context has order data
    let orderContext = ""
    if (context?.email && context?.cpf) {
      const orders = await lookupOrders(context.email, context.cpf)
      if (orders && orders.length > 0) {
        orderContext = "\n\n[DADOS DO PEDIDO DA CLIENTE - use para responder]\n" +
          orders.map(o => {
            let info = `Pedido #${o.numero}: ${o.status} | Pagamento: ${o.pagamento_status} (${o.metodo}) | Total: ${o.total} | Data: ${o.data}`
            if (o.rastreio) info += ` | Rastreio: ${o.rastreio}`
            if (o.cidade) info += ` | Destino: ${o.cidade}`
            return info
          }).join("\n")
      } else {
        orderContext = "\n\n[Nenhum pedido encontrado com esse email/CPF. Informe a cliente que os dados nao foram encontrados e peca para verificar se sao os mesmos usados na compra.]"
      }
    }

    // Add current message
    messages.push({ role: "user", content: message.trim() })

    // Call Claude API
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 300,
        system: SYSTEM_PROMPT + orderContext,
        messages,
      }),
    })

    if (!res.ok) {
      const err = await res.text()
      console.error("[Chat] Claude API error:", res.status, err.slice(0, 200))
      return new Response(JSON.stringify({ reply: "Ops, tive um probleminha aqui! Tenta de novo em alguns segundos 😊" }), { status: 200, headers })
    }

    const data = await res.json()
    let reply = data.content?.[0]?.text || "Desculpe, nao consegui processar sua pergunta. Tenta reformular?"

    // Detect notification tags and create alerts
    const tagMatch = reply.match(/\[NOTIFICAR:(\w+)\]/)
    if (tagMatch) {
      const type = tagMatch[1]
      reply = reply.replace(/\s*\[NOTIFICAR:\w+\]\s*/g, "").trim() // Remove tag from reply

      // Extract customer info from recent messages
      const allMsgs = [...(recentHistory.map((m: any) => m.content) || []), message].join(" ")
      const emailMatch = allMsgs.match(/[\w.-]+@[\w.-]+\.\w+/)
      const nameFromContext = context?.email ? allMsgs : ""

      const notifId = `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      const titles: Record<string, string> = {
        cancelamento: "Cliente quer cancelar pedido",
        reclamacao: "Cliente insatisfeito",
        problema_pagamento: "Problema no pagamento",
        urgente: "Atencao urgente necessaria",
      }
      db.execute(sql`
        INSERT INTO bia_notification (id, type, title, description, customer_email, session_id, status)
        VALUES (${notifId}, ${type}, ${titles[type] || type}, ${message.slice(0, 300)}, ${emailMatch?.[0] || null}, ${sessionId || null}, 'pending')
      `).catch(e => console.error("[Chat] notification error:", e.message))
    }

    // Log conversation
    logChat(sessionId || "unknown", message.trim(), reply)

    return new Response(JSON.stringify({ reply }), { status: 200, headers })
  } catch (err: any) {
    console.error("[Chat] error:", err.message)
    return new Response(JSON.stringify({ reply: "Ops, algo deu errado! Tenta novamente em instantes 😊" }), { status: 200, headers })
  }
}

export const OPTIONS: APIRoute = async () => {
  return new Response(null, { status: 204, headers: corsHeaders })
}
