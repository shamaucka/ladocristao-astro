import { pgTable, text, timestamp } from "drizzle-orm/pg-core"

export const checkoutEvent = pgTable("checkout_event", {
  id: text("id").primaryKey(),
  session_id: text("session_id").notNull(),
  order_id: text("order_id"),
  step: text("step").notNull(), // cart, identification, address, shipping, payment, purchase
  created_at: timestamp("created_at").defaultNow(),
})
