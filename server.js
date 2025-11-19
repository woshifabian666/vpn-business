import express from "express";
import bodyParser from "body-parser";
import Stripe from "stripe";
import https from "https";
import fetch from "node-fetch";
import dotenv from "dotenv";
import cors from "cors";
import { createClient } from "@supabase/supabase-js";

dotenv.config();

const app = express();
const port = 3000;

// Stripe
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// Supabase
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

// Outline config
const OUTLINE_API_URL = process.env.OUTLINE_API_URL;
const OUTLINE_CERT_SHA256 = process.env.OUTLINE_CERT_SHA256;

// Allow self-signed certificate
const httpsAgent = new https.Agent({
  rejectUnauthorized: false,
});

// Stripe requires raw body for webhooks
app.use(
  express.raw({ type: "application/json" }),
  (req, res, next) => next()
);

app.use(cors());
app.use(bodyParser.json());

// -----------------------------
// ✅ CREATE STRIPE CHECKOUT
// -----------------------------
app.post("/create-checkout-session", async (req, res) => {
  try {
    const { email, price } = req.body;

    console.log("🟦 Creating Stripe session for", email, "price:", price);

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      customer_email: email,
      line_items: [
        {
          price: price, // Stripe Price ID from dashboard
          quantity: 1,
        },
      ],
      success_url: "https://app.ugcvpn.com/dashboard?session_id={CHECKOUT_SESSION_ID}", // ✅ fixed
      cancel_url: "https://app.ugcvpn.com", // ✅ fixed
      metadata: { email },
    });

    res.json({ url: session.url });
  } catch (error) {
    console.error("❌ Stripe checkout error:", error);
    res.status(500).json({ error: error.message });
  }
});

// -----------------------------
// ✅ STRIPE WEBHOOK
// -----------------------------
app.post("/webhook", async (req, res) => {
  let event;

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      req.headers["stripe-signature"],
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error("Webhook signature error:", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const email = session.customer_details.email;

    console.log("🔔 Checkout complete:", email);

    // Determine number of keys
    let numKeys = 1;
    const amount = session.amount_total / 100;

    if (amount === 2) numKeys = 1;
    if (amount === 10) numKeys = 10;
    if (amount === 40) numKeys = 50;

    console.log("🔑 Keys to create:", numKeys);

    // Save subscription in Supabase
    await supabase.from("vpn_users").upsert({
      email,
      num_keys: numKeys,
      created_at: new Date().toISOString(),
    });

    console.log("💾 Stored in Supabase.");

    // Create Outline access keys
    for (let i = 0; i < numKeys; i++) {
      await createOutlineKey(email);
    }
  }

  res.json({ received: true });
});

// -----------------------------
// ✅ OUTLINE KEY CREATOR
// -----------------------------
async function createOutlineKey(email) {
  try {
    const response = await fetch(`${OUTLINE_API_URL}/access-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "admin-api-token": OUTLINE_CERT_SHA256,
      },
      body: JSON.stringify({ name: email }),
      agent: httpsAgent,
    });

    const data = await response.json();

    if (!response.ok) {
      console.error("❌ Failed to create Outline key:", data);
      return null;
    }

    console.log("✅ Created Outline key:", data);
    return data;
  } catch (error) {
    console.log("❌ Error creating Outline key:", error.message);
    return null;
  }
}

// -----------------------------
// ✅ GET KEYS FOR DASHBOARD
// -----------------------------
app.get("/keys", async (req, res) => {
  const email = req.query.email;
  if (!email) return res.json({ success: false, error: "Email required" });

  try {
    const response = await fetch(`${OUTLINE_API_URL}/access-keys`, {
      method: "GET",
      headers: {
        "admin-api-token": OUTLINE_CERT_SHA256,
      },
      agent: httpsAgent,
    });

    const data = await response.json();

    if (!response.ok) {
      console.error("❌ Fetch keys failed", data);
      return res.json({ success: false, error: "Failed to load keys" });
    }

    const userKeys = data.accessKeys.filter((k) =>
      k.name.startsWith(email)
    );

    res.json({ success: true, keys: userKeys });
  } catch (error) {
    console.error("❌ Error fetching keys:", error);
    res.json({ success: false, error: "Fetch failed" });
  }
});

app.listen(port, () => {
  console.log(`🚀 Server running on http://localhost:${port}`);
});