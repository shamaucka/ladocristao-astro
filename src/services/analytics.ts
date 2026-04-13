import { db } from "../db/index.js"
import { sql } from "drizzle-orm"

// Data minima: 02/04/2026 (dia 01 teve bug no site, antes era outra loja na conta de ads)
const MIN_DATE = "2026-04-02"

function dateRange(days: number) {
  const since = new Date(Date.now() - days * 86400000).toISOString().split("T")[0]
  return since < MIN_DATE ? MIN_DATE : since
}

// ========== OVERVIEW KPIs ==========

export async function getOverviewKPIs(days = 30) {
  const since = dateRange(days)
  // Período anterior para cálculo de variação %
  const prevEnd = since
  const prevStart = dateRange(days * 2)

  const r = await db.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE payment_status = 'paid' AND created_at >= ${since}::timestamp) as total_orders,
      COALESCE(SUM(total) FILTER (WHERE payment_status = 'paid' AND created_at >= ${since}::timestamp), 0) as revenue,
      COALESCE(AVG(total) FILTER (WHERE payment_status = 'paid' AND created_at >= ${since}::timestamp), 0) as avg_ticket,
      COUNT(DISTINCT customer_id) FILTER (WHERE payment_status = 'paid' AND created_at >= ${since}::timestamp) as unique_customers,
      COUNT(*) FILTER (WHERE payment_status = 'paid' AND created_at >= (NOW() AT TIME ZONE 'America/Sao_Paulo')::date::timestamp) as orders_today,
      COALESCE(SUM(total) FILTER (WHERE payment_status = 'paid' AND created_at >= (NOW() AT TIME ZONE 'America/Sao_Paulo')::date::timestamp), 0) as revenue_today,
      COALESCE(SUM(discount_amount) FILTER (WHERE payment_status = 'paid' AND created_at >= ${since}::timestamp), 0) as total_discounts,
      COALESCE(SUM(shipping_cost) FILTER (WHERE payment_status = 'paid' AND created_at >= ${since}::timestamp), 0) as total_shipping,
      COUNT(DISTINCT customer_id) FILTER (WHERE payment_status = 'paid' AND created_at >= ${since}::timestamp AND customer_id IN (
        SELECT customer_id FROM astro_order WHERE payment_status = 'paid' GROUP BY customer_id HAVING COUNT(*) > 1
      )) as repeat_customers,
      COUNT(*) FILTER (WHERE created_at >= ${since}::timestamp) as total_orders_all,
      -- Período anterior para comparação
      COUNT(*) FILTER (WHERE payment_status = 'paid' AND created_at >= ${prevStart}::timestamp AND created_at < ${prevEnd}::timestamp) as prev_orders,
      COALESCE(SUM(total) FILTER (WHERE payment_status = 'paid' AND created_at >= ${prevStart}::timestamp AND created_at < ${prevEnd}::timestamp), 0) as prev_revenue,
      COALESCE(AVG(total) FILTER (WHERE payment_status = 'paid' AND created_at >= ${prevStart}::timestamp AND created_at < ${prevEnd}::timestamp), 0) as prev_avg_ticket,
      COUNT(DISTINCT customer_id) FILTER (WHERE payment_status = 'paid' AND created_at >= ${prevStart}::timestamp AND created_at < ${prevEnd}::timestamp) as prev_customers
    FROM astro_order
    WHERE created_at >= ${prevStart}::timestamp
  `)
  return (r as any).rows?.[0] || {}
}

// ========== VENDAS POR DIA ==========

export async function getSalesByDay(days = 30) {
  const since = dateRange(days)
  const r = await db.execute(sql`
    SELECT
      DATE(created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo') as date,
      COUNT(*) FILTER (WHERE payment_status = 'paid') as orders,
      COALESCE(SUM(total) FILTER (WHERE payment_status = 'paid'), 0) as revenue,
      COUNT(*) as total_created
    FROM astro_order
    WHERE created_at >= ${since}::timestamp
    GROUP BY DATE(created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')
    ORDER BY date
  `)
  return (r as any).rows || []
}

// ========== PEDIDOS POR STATUS ==========

export async function getOrdersByStatus() {
  const r = await db.execute(sql`
    SELECT status, payment_status, COUNT(*) as count
    FROM astro_order
    GROUP BY status, payment_status
    ORDER BY count DESC
  `)
  return (r as any).rows || []
}

// ========== PEDIDOS POR METODO PAGAMENTO ==========

export async function getOrdersByPaymentMethod(days = 30) {
  const r = await db.execute(sql`
    SELECT
      COALESCE(payment_method, 'indefinido') as method,
      COUNT(*) as orders,
      COALESCE(SUM(total), 0) as revenue
    FROM astro_order
    WHERE payment_status = 'paid' AND created_at >= ${dateRange(days)}::timestamp
    GROUP BY payment_method
    ORDER BY revenue DESC
  `)
  return (r as any).rows || []
}

// ========== TOP PRODUTOS ==========

export async function getTopProducts(limit = 20) {
  const r = await db.execute(sql`
    SELECT
      item->>'title' as name,
      COALESCE(v.sku, item->>'sku') as sku,
      SUM((item->>'quantity')::int) as qty_sold,
      SUM((item->>'unit_price')::int * (item->>'quantity')::int) as revenue
    FROM astro_order o, jsonb_array_elements(o.items::jsonb) as item
    LEFT JOIN astro_product p ON p.handle = item->>'sku'
    LEFT JOIN astro_product_variant v ON v.product_id = p.id
    WHERE o.payment_status = 'paid'
    GROUP BY item->>'title', COALESCE(v.sku, item->>'sku')
    ORDER BY revenue DESC
    LIMIT ${limit}
  `)
  return (r as any).rows || []
}

// ========== DISTRIBUICAO GEOGRAFICA ==========

export async function getGeoDistribution(days = 90) {
  const r = await db.execute(sql`
    SELECT
      COALESCE(shipping_state, 'N/A') as state,
      COUNT(*) as orders,
      COALESCE(SUM(total), 0) as revenue
    FROM astro_order
    WHERE payment_status = 'paid' AND created_at >= ${dateRange(days)}::timestamp
    GROUP BY shipping_state
    ORDER BY revenue DESC
  `)
  return (r as any).rows || []
}

// ========== RFM ANALYSIS ==========

export async function getRFMAnalysis() {
  const r = await db.execute(sql`
    WITH customer_rfm AS (
      SELECT
        customer_id,
        customer_name,
        customer_email,
        MAX(created_at) as last_order,
        COUNT(*) as frequency,
        SUM(total) as monetary,
        EXTRACT(DAY FROM NOW() - MAX(created_at)) as recency_days
      FROM astro_order
      WHERE payment_status = 'paid' AND customer_id IS NOT NULL
      GROUP BY customer_id, customer_name, customer_email
    ),
    rfm_scores AS (
      SELECT *,
        CASE
          WHEN recency_days <= 30 THEN 3
          WHEN recency_days <= 90 THEN 2
          ELSE 1
        END as r_score,
        CASE
          WHEN frequency >= 3 THEN 3
          WHEN frequency >= 2 THEN 2
          ELSE 1
        END as f_score,
        CASE
          WHEN monetary >= 30000 THEN 3
          WHEN monetary >= 15000 THEN 2
          ELSE 1
        END as m_score
      FROM customer_rfm
    )
    SELECT *,
      CASE
        WHEN r_score >= 3 AND f_score >= 3 THEN 'campeoes'
        WHEN f_score >= 2 AND m_score >= 2 THEN 'leais'
        WHEN r_score >= 3 AND f_score = 1 THEN 'recentes'
        WHEN r_score = 2 AND f_score >= 2 THEN 'atencao'
        WHEN r_score = 1 AND f_score >= 2 THEN 'em_risco'
        ELSE 'inativos'
      END as segment
    FROM rfm_scores
    ORDER BY monetary DESC
  `)
  return (r as any).rows || []
}

// ========== COHORT MENSAL ==========

export async function getCohortAnalysis() {
  const r = await db.execute(sql`
    WITH first_orders AS (
      SELECT customer_id, DATE_TRUNC('month', MIN(created_at)) as cohort_month
      FROM astro_order
      WHERE payment_status = 'paid' AND customer_id IS NOT NULL
      GROUP BY customer_id
    ),
    order_months AS (
      SELECT o.customer_id, f.cohort_month, DATE_TRUNC('month', o.created_at) as order_month
      FROM astro_order o
      JOIN first_orders f ON o.customer_id = f.customer_id
      WHERE o.payment_status = 'paid'
    )
    SELECT
      cohort_month,
      EXTRACT(MONTH FROM order_month - cohort_month) as months_after,
      COUNT(DISTINCT customer_id) as customers
    FROM order_months
    GROUP BY cohort_month, months_after
    ORDER BY cohort_month, months_after
  `)
  return (r as any).rows || []
}

// ========== DRE FINANCEIRO ==========

export async function getDRE(days = 30, month?: string) {
  const CUSTO_PRODUTO = 1200  // R$12,00 por quadro (centavos)
  const CUSTO_FRETE = 1200    // R$12,00 por pedido (centavos)
  const MAO_DE_OBRA_PCT = 0.04 // 4% do valor vendido

  // Se month definido (ex: "2026-04"), filtra pelo mês inteiro
  let dateFilter: string
  let dateFilterEnd: string | null = null
  if (month) {
    dateFilter = `${month}-01`
    const [y, m] = month.split("-").map(Number)
    const nextMonth = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`
    dateFilterEnd = nextMonth
  } else {
    dateFilter = dateRange(days)
  }

  const r = dateFilterEnd
    ? await db.execute(sql`
        SELECT
          COALESCE(SUM(total), 0) as receita_bruta,
          COALESCE(SUM(discount_amount), 0) as descontos,
          COALESCE(SUM(shipping_cost), 0) as frete_cobrado,
          COALESCE(SUM(CASE WHEN payment_method = 'pix' THEN ROUND(total * 0.01) ELSE 0 END), 0) as taxa_pix,
          COALESCE(SUM(CASE WHEN payment_method = 'credit_card' THEN ROUND(total * 0.045) ELSE 0 END), 0) as taxa_cartao,
          COALESCE(SUM(ROUND(total * 0.0365)), 0) as pis_cofins,
          COUNT(*) as total_pedidos,
          COUNT(DISTINCT customer_id) as total_clientes,
          COALESCE(SUM(jsonb_array_length(items::jsonb)), 0) as total_itens
        FROM astro_order
        WHERE payment_status = 'paid' AND created_at >= ${dateFilter}::timestamp AND created_at < ${dateFilterEnd}::timestamp
      `)
    : await db.execute(sql`
        SELECT
          COALESCE(SUM(total), 0) as receita_bruta,
          COALESCE(SUM(discount_amount), 0) as descontos,
          COALESCE(SUM(shipping_cost), 0) as frete_cobrado,
          COALESCE(SUM(CASE WHEN payment_method = 'pix' THEN ROUND(total * 0.01) ELSE 0 END), 0) as taxa_pix,
          COALESCE(SUM(CASE WHEN payment_method = 'credit_card' THEN ROUND(total * 0.045) ELSE 0 END), 0) as taxa_cartao,
          COALESCE(SUM(ROUND(total * 0.0365)), 0) as pis_cofins,
          COUNT(*) as total_pedidos,
          COUNT(DISTINCT customer_id) as total_clientes,
          COALESCE(SUM(jsonb_array_length(items::jsonb)), 0) as total_itens
        FROM astro_order
        WHERE payment_status = 'paid' AND created_at >= ${dateFilter}::timestamp
      `)

  const row = (r as any).rows?.[0] || {}
  row.custo_produto = Number(row.total_itens || 0) * CUSTO_PRODUTO
  row.custo_frete_envio = Number(row.total_pedidos || 0) * CUSTO_FRETE
  row.mao_de_obra = Math.round(Number(row.receita_bruta || 0) * MAO_DE_OBRA_PCT)

  // Puxar gasto de marketing do Meta Ads para o mesmo período
  try {
    const adsData = await getMetaAdsInsights(days)
    if (adsData && !adsData.error && adsData.totals) {
      row.gasto_marketing = Math.round(adsData.totals.spend * 100) // converter para centavos
    }
  } catch { row.gasto_marketing = 0 }

  return row
}

// ========== PROMOCOES PERFORMANCE ==========

export async function getPromoPerformance(days = 90) {
  const r = await db.execute(sql`
    SELECT
      COALESCE(coupon_code, 'sem_cupom') as coupon,
      COUNT(*) as orders,
      COALESCE(SUM(total), 0) as revenue,
      COALESCE(SUM(discount_amount), 0) as discount_given
    FROM astro_order
    WHERE payment_status = 'paid' AND created_at >= ${dateRange(days)}::timestamp
    GROUP BY coupon_code
    ORDER BY orders DESC
  `)
  return (r as any).rows || []
}

// ========== ESTOQUE ==========

export async function getStockAnalysis() {
  const r = await db.execute(sql`
    WITH product_velocity AS (
      SELECT
        item->>'sku' as sku,
        item->>'title' as name,
        SUM((item->>'quantity')::int) as sold_30d
      FROM astro_order, jsonb_array_elements(items::jsonb) as item
      WHERE payment_status = 'paid' AND created_at >= NOW() - INTERVAL '30 days'
      GROUP BY item->>'sku', item->>'title'
    )
    SELECT
      p.title as name,
      COALESCE(v.sku, p.handle) as sku,
      50 as stock,
      COALESCE(pv.sold_30d, 0) as sold_30d,
      CASE WHEN COALESCE(pv.sold_30d, 0) > 0 THEN ROUND(50.0 / (pv.sold_30d / 30.0)) ELSE 999 END as days_to_stockout,
      ROUND(COALESCE(pv.sold_30d, 0) / 30.0, 2) as velocity_per_day
    FROM astro_product p
    LEFT JOIN astro_product_variant v ON v.product_id = p.id
    LEFT JOIN product_velocity pv ON pv.sku = p.handle OR pv.sku = v.sku
    WHERE p.status = 'published'
    ORDER BY sold_30d DESC NULLS LAST
    LIMIT 50
  `)
  return (r as any).rows || []
}

// ========== VENDAS POR HORA ==========

export async function getSalesByHour(days = 30) {
  const r = await db.execute(sql`
    SELECT
      EXTRACT(HOUR FROM created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo') as hour,
      COUNT(*) as orders,
      COALESCE(SUM(total), 0) as revenue
    FROM astro_order
    WHERE payment_status = 'paid' AND created_at >= ${dateRange(days)}::timestamp
    GROUP BY hour
    ORDER BY hour
  `)
  return (r as any).rows || []
}

// ========== META ADS (Facebook/Instagram) ==========

export async function getMetaAdsInsights(days = 30) {
  const adAccountId = process.env.META_AD_ACCOUNT_ID
  const accessToken = process.env.META_ADS_TOKEN || process.env.META_CAPI_TOKEN

  if (!adAccountId || !accessToken) {
    return { error: "META_AD_ACCOUNT_ID ou META_ADS_TOKEN nao configurado" }
  }

  try {
    const calcSince = new Date(Date.now() - days * 86400000).toISOString().split("T")[0]
    const since = calcSince < MIN_DATE ? MIN_DATE : calcSince
    const until = new Date().toISOString().split("T")[0]

    const url = `https://graph.facebook.com/v21.0/${adAccountId}/insights?fields=spend,impressions,clicks,ctr,cpc,cpm,actions,action_values,cost_per_action_type&time_range={"since":"${since}","until":"${until}"}&time_increment=1`

    const res = await fetch(url, { headers: { "Authorization": `Bearer ${accessToken}` } })
    const data = await res.json()

    if (data.error) {
      console.error("[Meta Ads]", data.error.message)
      return { error: data.error.message }
    }

    // Processar dados
    const daily = (data.data || []).map((d: any) => {
      const actions = d.actions || []
      const purchases = actions.find((a: any) => a.action_type === "purchase")
      const purchaseValue = (d.action_values || []).find((a: any) => a.action_type === "purchase")
      const landingPageView = actions.find((a: any) => a.action_type === "landing_page_view")
      const addToCart = actions.find((a: any) => a.action_type === "offsite_conversion.fb_pixel_add_to_cart" || a.action_type === "add_to_cart")
      const initiateCheckout = actions.find((a: any) => a.action_type === "offsite_conversion.fb_pixel_initiate_checkout" || a.action_type === "initiate_checkout")
      return {
        date: d.date_start,
        spend: parseFloat(d.spend || 0),
        impressions: parseInt(d.impressions || 0),
        clicks: parseInt(d.clicks || 0),
        ctr: parseFloat(d.ctr || 0),
        cpc: parseFloat(d.cpc || 0),
        cpm: parseFloat(d.cpm || 0),
        purchases: parseInt(purchases?.value || 0),
        purchase_value: parseFloat(purchaseValue?.value || 0),
        roas: parseFloat(d.spend) > 0 ? parseFloat(purchaseValue?.value || 0) / parseFloat(d.spend) : 0,
        landing_page_views: parseInt(landingPageView?.value || 0),
        add_to_cart: parseInt(addToCart?.value || 0),
        initiate_checkout: parseInt(initiateCheckout?.value || 0),
        actions, // raw para debug
      }
    })

    // Totais
    const totals = daily.reduce((acc: any, d: any) => ({
      spend: acc.spend + d.spend,
      impressions: acc.impressions + d.impressions,
      clicks: acc.clicks + d.clicks,
      purchases: acc.purchases + d.purchases,
      purchase_value: acc.purchase_value + d.purchase_value,
      landing_page_views: acc.landing_page_views + d.landing_page_views,
      add_to_cart: acc.add_to_cart + d.add_to_cart,
      initiate_checkout: acc.initiate_checkout + d.initiate_checkout,
    }), { spend: 0, impressions: 0, clicks: 0, purchases: 0, purchase_value: 0, landing_page_views: 0, add_to_cart: 0, initiate_checkout: 0 })

    totals.ctr = totals.impressions > 0 ? (totals.clicks / totals.impressions * 100) : 0
    totals.cpc = totals.clicks > 0 ? (totals.spend / totals.clicks) : 0
    totals.cpm = totals.impressions > 0 ? (totals.spend / totals.impressions * 1000) : 0
    totals.roas = totals.spend > 0 ? (totals.purchase_value / totals.spend) : 0
    totals.cpa = totals.purchases > 0 ? (totals.spend / totals.purchases) : 0

    return { daily, totals }
  } catch (e: any) {
    console.error("[Meta Ads] Error:", e.message)
    return { error: e.message }
  }
}

// ========== TAXA CARRINHO ABANDONADO ==========

export async function getCartAbandonmentRate(days = 30) {
  // Pedidos criados (checkout iniciado) vs pedidos pagos
  const since = dateRange(days)
  const r = await db.execute(sql`
    SELECT
      COUNT(*) as total_created,
      COUNT(*) FILTER (WHERE payment_status = 'paid') as total_paid,
      COUNT(*) FILTER (WHERE payment_status = 'pending') as total_pending,
      COUNT(*) FILTER (WHERE payment_method = 'pix' AND payment_status = 'pending') as pix_pending,
      COUNT(*) FILTER (WHERE payment_method = 'credit_card' AND payment_status = 'pending') as card_pending
    FROM astro_order
    WHERE created_at >= ${since}::timestamp
  `)
  const row = (r as any).rows?.[0] || {}
  const created = Number(row.total_created || 0)
  const paid = Number(row.total_paid || 0)
  const abandoned = created - paid
  return {
    ...row,
    abandoned,
    abandonment_rate: created > 0 ? ((abandoned / created) * 100) : 0,
    conversion_rate: created > 0 ? ((paid / created) * 100) : 0,
  }
}

// ========== FUNIL DE CHECKOUT ==========

export async function getCheckoutFunnel(days = 30) {
  const since = dateRange(days)
  try {
    const r = await db.execute(sql`
      SELECT step, COUNT(DISTINCT session_id) as users
      FROM checkout_event
      WHERE created_at >= ${since}::timestamp
      GROUP BY step
      ORDER BY CASE step
        WHEN 'cart' THEN 1
        WHEN 'identification' THEN 2
        WHEN 'address' THEN 3
        WHEN 'payment' THEN 4
        WHEN 'order_created' THEN 5
        WHEN 'purchase' THEN 6
      END
    `)
    const rows = (r as any).rows || []
    const stepLabels: Record<string, string> = {
      cart: "Carrinho",
      identification: "Identificacao",
      address: "Endereco",
      payment: "Pagamento",
      order_created: "Pedido Finalizado",
      purchase: "Pedido Pago",
    }
    const steps = ["cart", "identification", "address", "payment", "order_created", "purchase"]
    const dataMap = new Map(rows.map((r: any) => [r.step, Number(r.users)]))
    return steps.map((step, i) => {
      const users = dataMap.get(step) || 0
      const prev = i > 0 ? (dataMap.get(steps[i - 1]) || 0) : 0
      return {
        step,
        label: stepLabels[step] || step,
        users,
        rate: i > 0 && prev > 0 ? ((users / prev) * 100) : 100,
      }
    })
  } catch (e: any) {
    console.error("[Analytics] checkout funnel:", e.message)
    return []
  }
}

// ========== CLASSIFICACAO DE PRODUTOS ==========

export async function getProductClassification(days = 30) {
  const since = dateRange(days)
  const r = await db.execute(sql`
    WITH product_stats AS (
      SELECT
        item->>'title' as name,
        COALESCE(v.sku, item->>'sku') as sku,
        SUM((item->>'quantity')::int) as qty_sold,
        SUM((item->>'unit_price')::int * (item->>'quantity')::int) as revenue,
        COUNT(DISTINCT o.id) as order_count
      FROM astro_order o, jsonb_array_elements(o.items::jsonb) as item
      LEFT JOIN astro_product p ON p.handle = item->>'sku'
      LEFT JOIN astro_product_variant v ON v.product_id = p.id
      WHERE o.payment_status = 'paid' AND o.created_at >= ${since}::timestamp
      GROUP BY item->>'title', COALESCE(v.sku, item->>'sku')
    ),
    percentiles AS (
      SELECT
        PERCENTILE_CONT(0.6) WITHIN GROUP (ORDER BY qty_sold) as p60_qty,
        PERCENTILE_CONT(0.6) WITHIN GROUP (ORDER BY revenue) as p60_revenue
      FROM product_stats
      WHERE qty_sold > 0
    )
    SELECT ps.*,
      CASE
        WHEN ps.qty_sold >= p.p60_qty AND ps.revenue >= p.p60_revenue THEN 'estrela'
        WHEN ps.qty_sold >= p.p60_qty AND ps.revenue < p.p60_revenue THEN 'gerador_trafego'
        WHEN ps.qty_sold < p.p60_qty AND ps.revenue >= p.p60_revenue THEN 'conversor'
        WHEN ps.qty_sold > 0 AND ps.qty_sold < p.p60_qty THEN 'novo'
        ELSE 'peso_morto'
      END as classification
    FROM product_stats ps, percentiles p
    ORDER BY revenue DESC
  `)
  return (r as any).rows || []
}

// ========== CAC PAYBACK ==========

export async function getCACPayback(days = 30) {
  // CAC = gasto marketing / novos clientes
  // Payback = CAC / ticket médio mensal por cliente
  const since = dateRange(days)

  const r = await db.execute(sql`
    SELECT
      COUNT(DISTINCT customer_id) as total_customers,
      COALESCE(AVG(total), 0) as avg_ticket,
      COALESCE(SUM(total), 0) as total_revenue
    FROM astro_order
    WHERE payment_status = 'paid' AND created_at >= ${since}::timestamp
  `)
  const row = (r as any).rows?.[0] || {}

  // Buscar gasto de marketing
  let adSpend = 0
  try {
    const adsData = await getMetaAdsInsights(days)
    if (adsData?.totals?.spend) adSpend = adsData.totals.spend * 100 // centavos
  } catch {}

  const customers = Number(row.total_customers || 1)
  const avgTicket = Number(row.avg_ticket || 0)
  const cac = adSpend / customers
  const paybackOrders = avgTicket > 0 ? Math.ceil(cac / avgTicket) : 0
  const ltv30d = Number(row.total_revenue || 0) / customers

  return {
    cac: Math.round(cac),
    avg_ticket: Math.round(avgTicket),
    payback_orders: paybackOrders,
    ltv_30d: Math.round(ltv30d),
    ltv_cac_ratio: cac > 0 ? +(ltv30d / cac * 100).toFixed(0) / 100 : 0,
    ad_spend: Math.round(adSpend),
    total_customers: customers,
  }
}

// ========== ALERTAS ==========

export async function getAlerts() {
  const alerts: Array<{ type: string; level: string; message: string }> = []

  // 1. Vendas hoje vs ontem
  const r1 = await db.execute(sql`
    SELECT
      COALESCE(SUM(total) FILTER (WHERE DATE(created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo') = (NOW() AT TIME ZONE 'America/Sao_Paulo')::date AND payment_status = 'paid'), 0) as today,
      COALESCE(SUM(total) FILTER (WHERE DATE(created_at AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo') = (NOW() AT TIME ZONE 'America/Sao_Paulo')::date - 1 AND payment_status = 'paid'), 0) as yesterday
    FROM astro_order
  `)
  const sales = (r1 as any).rows?.[0] || {}
  const today = Number(sales.today || 0)
  const yesterday = Number(sales.yesterday || 0)
  if (yesterday > 0 && today < yesterday * 0.5) {
    alerts.push({ type: "vendas", level: "warning", message: `Vendas hoje (R$${(today/100).toFixed(2)}) caíram mais de 50% vs ontem (R$${(yesterday/100).toFixed(2)})` })
  }
  if (today > yesterday * 1.5 && today > 0) {
    alerts.push({ type: "vendas", level: "success", message: `Vendas hoje (R$${(today/100).toFixed(2)}) subiram 50%+ vs ontem!` })
  }

  // 2. Pedidos PIX pendentes (possivelmente pagos)
  const r2 = await db.execute(sql`
    SELECT COUNT(*) as count FROM astro_order
    WHERE payment_method = 'pix' AND payment_status = 'pending'
    AND created_at >= NOW() - INTERVAL '48 hours'
  `)
  const pixPending = Number((r2 as any).rows?.[0]?.count || 0)
  if (pixPending > 0) {
    alerts.push({ type: "pix", level: "info", message: `${pixPending} pedido(s) PIX pendente(s) nas últimas 48h — verificar Woovi` })
  }

  // 3. Produtos sem venda nos últimos 7 dias (top vendidos que pararam)
  const r3 = await db.execute(sql`
    SELECT COUNT(*) as count FROM astro_product
    WHERE status = 'published' AND sales_count > 0
    AND id NOT IN (
      SELECT DISTINCT p.id FROM astro_product p
      JOIN astro_product_variant v ON v.product_id = p.id
      JOIN astro_order o ON o.payment_status = 'paid' AND o.created_at >= NOW() - INTERVAL '7 days'
      AND o.items::text LIKE '%' || v.sku || '%'
    )
  `)

  return alerts
}
