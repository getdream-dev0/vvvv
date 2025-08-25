import express from "express";
import { supabase } from "../utils/supabase.js";
import { authenticate } from "../../middleware/authMiddleware.js";

const router = express.Router();

router.get("/balance", authenticate, async (req, res) => {
  try {
    const userId = req.user.sub;
    const { data, error } = await supabase.from("credits_ledger").select("change").eq("user_id", userId);
    if (error) throw error;
    const balance = data.reduce((sum, entry) => sum + entry.change, 0);
    res.json({ balance });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to fetch balance" });
  }
});

router.post("/modify", authenticate, async (req, res) => {
  try {
    const userId = req.user.sub;
    const { amount, reason } = req.body;

    if (typeof amount !== "number") {
      return res.status(400).json({ error: "Numeric 'amount' is required" });
    }

    const { error: insertError } = await supabase
      .from("credits_ledger")
      .insert([{ user_id: userId, change: amount, reason }]);

    if (insertError) throw insertError;

    // Query updated balance
    const { data, error: selectError } = await supabase.from("credits_ledger").select("change").eq("user_id", userId);

    if (selectError) throw selectError;

    const balance = data.reduce((sum, row) => sum + (row.change || 0), 0);

    res.json({ balance, success: true });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
});

router.get("/transaction", authenticate, async (req, res) => {
  const userId = req.user.sub;
  try {
    const { data, error } = await supabase
      .from("credits_ledger")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (error) throw error;
    res.json({ data, success: true });
  } catch (error) {
    console.log(error);
    return res.status(500).json({ error: error.message });
  }
});

export default router;
