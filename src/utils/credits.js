import { supabase } from "./supabase.js";

export async function getUserBalance(userId) {
  const { data, error } = await supabase.from("credits_ledger").select("change").eq("user_id", userId);

  if (error) throw error;

  const balance = data.reduce((sum, row) => sum + (row.change || 0), 0);
  return balance;
}

export async function deductCredits(userId, amount, reason) {
  const balance = await getUserBalance(userId);

  if (balance < amount) {
    throw new Error("Insufficient credits");
  }

  const { error: insertError } = await supabase
    .from("credits_ledger")
    .insert([{ user_id: userId, change: -amount, reason }]);

  if (insertError) throw insertError;
  return balance - amount;
}
