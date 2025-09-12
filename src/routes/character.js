import express from "express";
import { supabase } from "../utils/supabase.js";
import { authenticate } from "../../middleware/authMiddleware.js";
import { deductCredits, getUserBalance } from "../utils/credits.js";
import { assignUniqueVoiceId, assignVoices } from "../utils/function.js";
import { getIO } from "../socket.js";
import axios from "axios";
import OpenAI from "openai";
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});
const TTAPI_KEY = process.env.TTAPI_KEY;
const TTAPIBaseUrl = "https://api.ttapi.io";
const BASE_URL = process.env.BASE_URL;
const MODEL_LABS_KEY = process.env.MODEL_LABS_KEY;
const ModelLabsBaseUrl = "https://modelslab.com";
const router = express.Router();

router.get("/", async (req, res) => {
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
      .is("user_id", null);

    if (error) throw error;
    res.json(data);
  } catch (err) {
    if (err) return res.status(500).json({ err: err.message });
  }
});
router.get("/me", authenticate, async (req, res) => {
  try {
    const userId = req.user.sub;
    const { data, error } = await supabase
      .from("characters")
      .select(
        `
        *,
        resized_images(*),
        body_images(*)
      `
      )
      .eq("user_id", userId);

    if (error) throw error;

    res.json(data);
  } catch (err) {
    return res.status(500).json({ err: err.message });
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
    res.status(500).json({ error: "Failed to create character" });
  }
});

router.post("/info-generation", authenticate, async (req, res) => {
  const io = getIO();
  const toDeductAmount = 25;
  try {
    const userId = req.user.sub;
    const { attributes, name, isAnime, age, socketId } = req.body;
    const currentBalance = await getUserBalance(userId);
    if (currentBalance < toDeductAmount) {
      return res.status(402).json({ success: false, error: "Insufficient credits" });
    }
    const descriptionPrompt = `You are a creative writer. 
      I will provide attributes of a fictional character. 
      Generate exactly one short one-liner that captures their essence. 
      Do not mention that you are an AI, do not explain, and do not add disclaimers. 
      Do not list the attributes directly. 
      Instead, describe their vibe, energy, or personality in a catchy, concise way. 
      Keep it under 40 words.
      Output ONLY the one-liner, nothing else.
      Attributes: ${JSON.stringify(attributes, null, 2)}
  `;
    const completion = await openai.chat.completions.create({
      model: "gpt-5-chat-latest",
      messages: [{ role: "user", content: descriptionPrompt }],
    });

    const description = completion.choices[0]?.message?.content || "No description generated.";
    const { data: character, error: insertError } = await supabase
      .from("characters")
      .insert([
        {
          first_name: name?.split(" ")[0] || null,
          last_name: name?.split(" ")[1] || null,
          description,
          is_anime: isAnime,
          attributes,
          user_id: userId,
          age,
          is_new: false,
          is_premium: false,
          has_video: false,
          premium_model_experiment_description: description,
          white_desktop_premium_model_experiment_image: null,
        },
      ])
      .select()
      .single();

    assignUniqueVoiceId(character.id, attributes);
    const webhookConfigEndpoint = `${BASE_URL}image/create-character/webhook?character_id=${encodeURIComponent(
      character.id
    )}&socketId=${encodeURIComponent(socketId)}&userId=${encodeURIComponent(userId)}`;

    let imagePrompt = `${description}. A portrait of a character with traits like: ${JSON.stringify(
      attributes,
      null,
      2
    )}.`;
    if (isAnime) {
      imagePrompt +=
        " |(1girl, solo, masterpiece, 8k, HDR,) Beautiful anime character portrait, detailed outfit, soft shading, clean anime line art, vibrant colors, model pose, detailed background in anime style, studio-quality anime illustration, reliastic background, looking at the viewer, close-up (face + top body), and in cozy room background no watermark beautiful, gorgeous, selfie-like photo";
    } else {
      imagePrompt +=
        " |(1girl, solo, masterpiece, 8k, HDR,) Realistic portrait , detailed outfit, cinematic lighting, natural skin texture, ultra-detailed, high quality DSLR, 8k, depth of field, photorealistic, reliastic background, looking at the viewer, close-up (face + top body), and in cozy room background no watermark beautiful, gorgeous, selfie-like photo";
    }

    const payload = {
      prompt: imagePrompt,
      key: MODEL_LABS_KEY,
      model_id: "nano-banana",
      samples: "4",
      negative_prompt:
        "(worst quality:2), (low quality:2), (normal quality:2), (jpeg artifacts), (blurry), (duplicate), (morbid), (mutilated), (out of frame), (extra limbs), (bad anatomy), (disfigured), (deformed), (cross-eye), (glitch), (oversaturated), (overexposed), (underexposed), (bad proportions), (bad hands), (bad feet), (cloned face), (long neck), (missing arms), (missing legs), (extra fingers), (fused fingers), (poorly drawn hands), (poorly drawn face), (mutation), (deformed eyes), watermark, text, logo, signature, grainy, tiling, censored, nsfw, ugly, blurry eyes, noisy image, bad lighting, unnatural skin, asymmetry",
      height: "1024",
      width: "1024",
      safety_checker: false,
      seed: null,
      base64: false,
      webhook: webhookConfigEndpoint,
      track_id: null,
    };
    const response = await axios.post(`${ModelLabsBaseUrl}/api/v7/images/text-to-image`, payload);
    const data = response.data;
    if (data.status === "success") {
      const jobId = response.data?.id;
      await deductCredits(userId, toDeductAmount, "image generated");
      const balance = await getUserBalance(userId);

      io.to(socketId).emit("balance", balance);

      return res.status(200).json({
        success: true,
        character,
        jobId,
        balance,
        message: "Character is creating",
      });
    }
  } catch (error) {
    console.log(error, "error");
    res.status(500).json({
      success: false,
      error: error.message,
    });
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

router.get("/voice-seeding", async (req, res) => {
  try {
    await assignVoices();
    return res.status(200).json({
      message: "voice seeded",
    });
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
    res.status(500).json({ error: "Failed to delete character" });
  }
});

export default router;
