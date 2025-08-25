import express from "express";
import { supabase } from "../utils/supabase.js";
import { authenticate } from "../../middleware/authMiddleware.js";

const router = express.Router();

router.get("/", async (req, res) => {
  console.log("getting all character");
  try {
    const { data, error } = await supabase.from("characters").select(`
      *,
      resized_images(*),
      body_images(*)
    `);

    if (error) throw error;
    res.json(data);
  } catch (err) {
    console.log(err);
    if (err) return res.status(500).json({ err: err.message });
  }
});

router.post("/", async (req, res) => {
  const {
    id,
    first_name,
    last_name,
    age,
    description,
    is_anime,
    is_new,
    is_premium,
    has_video,
    premium_model_experiment_description,
    white_desktop_premium_model_experiment_image,
    white_mobile_premium_model_experiment_image,
    dark_desktop_premium_model_experiment_image,
    dark_mobile_premium_model_experiment_image,
    video_mobile,
    video_desktop,
    resized_images = [],
    body_images = [],
  } = req.body;

  const characterPayload = {
    id,
    first_name,
    last_name,
    age,
    description,
    is_anime,
    is_new,
    is_premium,
    has_video,
    premium_model_experiment_description,
    white_desktop_premium_model_experiment_image,
    white_mobile_premium_model_experiment_image,
    dark_desktop_premium_model_experiment_image,
    dark_mobile_premium_model_experiment_image,
    video_mobile,
    video_desktop,
  };

  try {
    const { error: insertError } = await supabase.from("characters").insert(characterPayload);

    if (insertError) throw insertError;

    if (resized_images.length) {
      const resizedPayload = resized_images.map((img) => ({
        character_id: id,
        ...img,
      }));

      const { error: resizedError } = await supabase.from("resized_images").insert(resizedPayload);

      if (resizedError) throw resizedError;
    }

    if (body_images.length) {
      const bodyPayload = body_images.map((url) => ({
        character_id: id,
        image_url: url,
      }));

      const { error: bodyError } = await supabase.from("body_images").insert(bodyPayload);

      if (bodyError) throw bodyError;
    }

    res.status(201).json({ message: "Character created successfully" });
  } catch (err) {
    console.error("Error creating character:", err.message);
    res.status(500).json({ error: "Failed to create character" });
  }
});

router.get("/conversation", authenticate, async (req, res) => {
  const userId = req.user.sub;

  try {
    // Step 1: Get all character IDs the user has chatted with
    const { data: charIdsData, error: charIdsError } = await supabase
      .from("messages")
      .select("character_id", { distinct: true })
      .eq("user_id", userId)
      .not("character_id", "is", null);

    if (charIdsError) throw charIdsError;

    const characterIds = charIdsData.map((row) => row.character_id);

    if (characterIds.length === 0) {
      return res.json({ characters: [] });
    }

    // Step 2: Fetch all character details
    const { data: characters, error: charactersError } = await supabase
      .from("characters")
      .select(
        `
        *,
        resized_images(*),
        body_images(*)
      `
      )
      .in("id", characterIds);

    if (charactersError) throw charactersError;

    // Step 3: Get the last message for each character
    const { data: lastMessages, error: lastMessagesError } = await supabase
      .from("messages")
      .select("*")
      .eq("user_id", userId)
      .in("character_id", characterIds)
      .order("created_at", { ascending: false });

    if (lastMessagesError) throw lastMessagesError;

    // Pick only the most recent message for each character
    const latestByCharacter = {};
    for (const msg of lastMessages) {
      if (!latestByCharacter[msg.character_id]) {
        latestByCharacter[msg.character_id] = msg;
      }
    }

    // Step 4: Merge last message into characters
    const result = characters.map((char) => ({
      ...char,
      last_message: latestByCharacter[char.id] || null,
    }));

    result.sort((a, b) => {
      const aTime = a.last_message ? new Date(a.last_message.created_at).getTime() : 0;
      const bTime = b.last_message ? new Date(b.last_message.created_at).getTime() : 0;
      return bTime - aTime;
    });

    res.json({ characters: result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/history", authenticate, async (req, res) => {
  const userId = req.user.sub;
  const { character_id } = req.query;
  if (!character_id) {
    return res.status(400).json({ error: "character_id is required" });
  }
  try {
    const { data, error } = await supabase
      .from("messages")
      .select("*")
      .eq("user_id", userId)
      .eq("character_id", character_id)
      .order("created_at", { ascending: true });
    if (error) throw error;
    res.json({ history: data });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id", async (req, res) => {
  const { id } = req.params;

  try {
    const { data, error } = await supabase
      .from("characters")
      .select(
        `
        *,
        resized_images(*),
        body_images(*)
      `
      )
      .eq("id", id)
      .single();

    if (error || !data) throw error;

    res.status(200).json(data);
  } catch (err) {
    console.error(`Error fetching character ${id}:`, err.message);
    res.status(500).json({ error: "Character not found" });
  }
});

router.delete("/:id", async (req, res) => {
  const { id } = req.params;

  try {
    await supabase.from("resized_images").delete().eq("character_id", id);
    await supabase.from("body_images").delete().eq("character_id", id);

    const { error } = await supabase.from("characters").delete().eq("id", id);

    if (error) throw error;

    res.status(200).json({ message: "Character deleted successfully" });
  } catch (err) {
    console.error(`Error deleting character ${id}:`, err.message);
    res.status(500).json({ error: "Failed to delete character" });
  }
});

export default router;
