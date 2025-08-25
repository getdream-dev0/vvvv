import express from "express";
import { authenticate } from "../../middleware/authMiddleware.js";
import { supabase, supabaseAdmin } from "../utils/supabase.js";
import OpenAI from "openai";
import { getIO } from "../socket.js";
import axios from "axios";
import fetch from "node-fetch";
import { v4 as uuidv4 } from "uuid";

const router = express.Router();
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});
const TTAPI_KEY = process.env.TTAPI_KEY;
const TTAPIBaseUrl = "https://api.ttapi.io";
const BASE_URL = process.env.BASE_URL;
async function getUserBalance(userId) {
  const { data, error } = await supabase.from("credits_ledger").select("change").eq("user_id", userId);

  if (error) throw error;

  const balance = data.reduce((sum, row) => sum + (row.change || 0), 0);
  return balance;
}

async function deductCredits(userId, amount, reason) {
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
async function checkNsfwWithOpenAI(prompt) {
  try {
    const response = await openai.moderations.create({
      model: "omni-moderation-latest",
      input: prompt,
    });

    return response.results[0];
  } catch (err) {
    return null;
  }
}
async function getCharacterById(character_id) {
  const { data, error } = await supabase.from("characters").select("*").eq("id", character_id).single();
  if (error) {
    throw new Error("Character fetch failed");
  }
  return data;
}

router.post("/nsfw", authenticate, async (req, res) => {
  try {
    const userId = req.user.sub;
    const { prompt, character_id } = req.body;
    const moderation = await checkNsfwWithOpenAI(prompt);
    if (!moderation || moderation.flagged) {
      const nsfwMessage = "I can't do this. Let's change the topic";
      await saveMessage({
        user_id: userId,
        character_id,
        sender_type: "user",
        message_type: "text",
        content: prompt,
      });

      await saveMessage({
        user_id: userId,
        character_id,
        sender_type: "character",
        message_type: "text",
        content: nsfwMessage,
      });
      res.status(200).json({ valid: false, reason: "NSFW content" });
      return;
    }
    res.status(200).json({ valid: true, reason: "Safe content" });
  } catch (err) {
    res.status(400).json({ valid: false, reason: "NSFW content" });
  }
});

router.post("/text", authenticate, async (req, res) => {
  const userId = req.user.sub;
  const { message, socketId, character_id } = req.body;
  const toDeductAmount = 1;
  const io = getIO();
  try {
    const currentBalance = await getUserBalance(userId);
    if (currentBalance < toDeductAmount) {
      return res.status(402).json({ error: "Insufficient credits" });
    }
    const character = await getCharacterById(character_id);
    if (!character) {
      return res.status(404).json({ error: "Character not found" });
    }
    const { data: history, error: historyError } = await supabase
      .from("messages")
      .select("sender_type, content")
      .eq("user_id", userId)
      .eq("character_id", character_id)
      .order("created_at", { ascending: true })
      .limit(15);
    if (historyError) throw historyError;
    const chatHistory = history.map((msg) => ({
      role: msg.sender_type === "user" ? "user" : "assistant",
      content: msg.content,
    }));
    const messages = [
      {
        role: "system",
        content: `You are roleplaying as the following character:\n\n${character.description}\n\nStay in character at all times. Answer naturally as this character would, not like an AI assistant.`,
      },
      ...chatHistory,
      { role: "user", content: message },
    ];
    const completion = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      messages,
      stream: true,
    });
    let fullResponse = "";
    for await (const chunk of completion) {
      const token = chunk.choices[0]?.delta?.content || "";
      if (token) {
        fullResponse += token;
        io.to(socketId).emit("token", token);
      }
    }
    await saveMessage({
      user_id: userId,
      character_id,
      sender_type: "user",
      message_type: "text",
      content: message,
    });
    await saveMessage({
      user_id: userId,
      character_id,
      sender_type: "character",
      message_type: "text",
      content: fullResponse,
    });
    try {
      const balance = await deductCredits(userId, toDeductAmount, "text is generated");
      io.to(socketId).emit("balance", balance);
    } catch (creditErr) {
      io.to(socketId).emit("error", creditErr.message);
    }
    io.to(socketId).emit("done");
    res.json({ status: "streaming ended" });
  } catch (err) {
    io.to(socketId).emit("error", err.message);
    res.status(500).json({ error: err.message });
  }
});

router.post("/generate", authenticate, async (req, res) => {
  const io = getIO();
  const toDeductAmount = 5;
  const userId = req.user.sub;
  const { prompt, referenceImage, socketId, character_id, isAnime } = req.body;

  try {
    if (!prompt) {
      return res.status(400).json({ success: false, error: "Prompt is required" });
    }

    const currentBalance = await getUserBalance(userId);
    if (currentBalance < toDeductAmount) {
      return res.status(402).json({ success: false, error: "Insufficient credits" });
    }

    await saveMessage({
      user_id: userId,
      character_id,
      sender_type: "user",
      message_type: "text",
      content: prompt,
    });
    const webhookConfigEndpoint = `${BASE_URL}image/webhook?character_id=${encodeURIComponent(
      character_id
    )}&socketId=${encodeURIComponent(socketId)}&userId=${encodeURIComponent(userId)}`;

    const basePrompt = isAnime
      ? "same face structure, same facial features, same skin tone, same body proportions, same hair style, detailed eyes, anime aesthetic, digital art style"
      : "detailed skin texture, sharp facial features, same face structure, same skin tone, same body proportions and alignment, professional photography quality";

    const cleanMessage = prompt.replace(/^send me a photo\s*/i, "");
    const finalPrompt = referenceImage
      ? `${basePrompt} --cref ${referenceImage} --cw 90 --ar 3:4 --v 6.1 --style raw --no text, watermark, multiple people, different face, major changes`
      : basePrompt;

    const payload = {
      prompt: `${cleanMessage} ${finalPrompt}`,
      hookUrl: webhookConfigEndpoint,
      mode: "fast",
      getUImages: false,
    };

    const response = await axios.post(`${TTAPIBaseUrl}/midjourney/v1/imagine`, payload, {
      headers: {
        "TT-API-KEY": TTAPI_KEY,
        "Content-Type": "application/json",
      },
    });

    const data = response.data;

    if (data?.status === "SUCCESS") {
      const balance = await deductCredits(userId, toDeductAmount, "image generated");
      io.to(socketId).emit("balance", balance);
      return res.status(200).json({
        success: true,
        taskId: data.data?.task_id,
        balance,
        message: "Image is generating.",
      });
    }

    await saveMessage({
      user_id: userId,
      character_id,
      sender_type: "character",
      message_type: "text",
      content: "I can't do this. Let's change the topic",
    });
    io.to(socketId).emit("imageGenerationError", { message: "Image not generated" });
    return res.status(500).json({ success: false, message: "Image not generated" });
  } catch (error) {
    await saveMessage({
      user_id: userId,
      character_id,
      sender_type: "character",
      message_type: "text",
      content: "I can't do this. Let's change the topic",
    });
    io.to(socketId).emit("imageGenerationError", { message: "Image not generated" });
    return res.status(500).json({ success: false, message: "Image not generated" });
  }
});

router.post("/webhook", async (req, res) => {
  const io = getIO();
  const body = req.body;
  const { data, status, message, jobId } = body || {};

  const characterId = req.query.character_id;
  const socketId = req.query.socketId;
  const userId = req.query.userId;

  try {
    if (status === "SUCCESS" && data?.images?.length > 0) {
      const finalImageUrl = data.images[0];

      // Fetch and upload to Supabase
      const response = await fetch(finalImageUrl);
      const buffer = await response.arrayBuffer();
      const fileName = `${characterId}/${Date.now()}.png`;

      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      if (sessionError) {
        throw new Error(`Authentication error: ${sessionError.message}`);
      }
      let uploadError;
      let retries = 3;

      while (retries > 0) {
        const { error: error } = await supabaseAdmin.storage
          .from("messages-media")
          .upload(fileName, Buffer.from(buffer), {
            contentType: "image/png",
            upsert: true,
          });

        if (!error) {
          uploadError = null;
          break;
        }
        uploadError = error;
        if (error.statusCode !== "403") {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
        retries--;
      }

      if (uploadError) {
        throw new Error(`Failed to upload image: ${uploadError.message}`);
      }
      const { data: urlData, error: publicUrlError } = supabaseAdmin.storage
        .from("messages-media")
        .getPublicUrl(fileName);
      if (publicUrlError) {
        throw publicUrlError;
      }

      const publicUrl = urlData.publicUrl;
      await saveMessage({
        user_id: userId,
        character_id: characterId,
        sender_type: "character",
        message_type: "image",
        content: null,
        media_url: publicUrl,
      });

      if (socketId) {
        io.to(socketId).emit("imageGenerated", {
          taskId: jobId,
          imageUrl: publicUrl,
          userId,
        });
        io.to(socketId).emit("done");
      } else {
        io.emit("imageGenerated", { taskId: jobId, imageUrl: publicUrl });
        io.emit("done");
      }
    } else {
      await saveMessage({
        user_id: userId,
        character_id: characterId,
        sender_type: "character",
        message_type: "text",
        content: "I can't do this. Let's change the topic",
      });
      io.emit("imageGenerationError", { taskId: jobId, error: "image is not generated" });
    }
    res.status(200).json({ received: true });
  } catch (err) {
    res.status(500).json({ error: "Failed in webhook" });
  }
});

router.post("/generate-bulk", authenticate, async (req, res) => {
  const io = getIO();
  const userId = req.user.sub;
  const { prompt, referenceImage, numImages, socketId, character_id, isAnime } = req.body;
  const toDeductAmount = 5 * numImages;
  try {
    if (!prompt || typeof prompt !== "string") {
      return res.status(400).json({ success: false, error: "Prompt is required" });
    }
    if (!numImages || numImages <= 0) {
      return res.status(400).json({ success: false, error: "numImages must be > 0" });
    }
    const currentBalance = await getUserBalance(userId);
    const totalJobs = Math.ceil(numImages / 4);
    const requiredCredits = totalJobs * toDeductAmount;
    if (currentBalance < requiredCredits) {
      return res.status(402).json({ success: false, error: "Insufficient credits" });
    }
    const bulkRequestId = uuidv4();
    const webhookConfigEndpoint = `${BASE_URL}image/bulkImage/webhook?character_id=${encodeURIComponent(
      character_id
    )}&socketId=${encodeURIComponent(socketId)}&userId=${encodeURIComponent(userId)}&bulkRequestId=${bulkRequestId}`;
    const basePrompt = isAnime
      ? "same face structure, same facial features, same skin tone, same body proportions, same hair style, detailed eyes, anime aesthetic, digital art style"
      : "detailed skin texture, sharp facial features, same face structure, same skin tone, same body proportions and alignment, professional photography quality";
    const cleanMessage = prompt.replace(/^send me a photo\s*/i, "") || prompt.replace(/^send me photo\s*/i, "");
    const finalPrompt = referenceImage
      ? `${basePrompt} --cref ${referenceImage} --cw 90 --ar 3:4 --v 6.1 --style raw --no text, watermark, multiple people, different face, major changes`
      : basePrompt;
    const fullPrompt = `${cleanMessage} ${finalPrompt}`;
    const allTasks = [];
    const jobsNeeded = Math.ceil(numImages / 4);
    for (let i = 0; i < jobsNeeded; i++) {
      const payload = {
        prompt: fullPrompt,
        hookUrl: webhookConfigEndpoint,
        mode: "fast",
        getUImages: false,
      };
      const response = await axios.post(`${TTAPIBaseUrl}/midjourney/v1/imagine`, payload, {
        headers: {
          "TT-API-KEY": TTAPI_KEY,
          "Content-Type": "application/json",
        },
      });
      const data = response.data;
      if (data?.status === "SUCCESS") {
        allTasks.push({ taskId: data.data?.task_id, prompt });
      }
    }
    const balance = await deductCredits(userId, requiredCredits, `${numImages} images generated in bulk`);
    io.to(socketId).emit("balance", balance);
    return res.status(200).json({
      success: true,
      tasks: allTasks,
      bulkRequestId,
      balance,
      message: `Queued ${allTasks.length} MidJourney jobs (~${numImages} images).`,
    });
  } catch (error) {
    io.to(socketId).emit("imageGenerationError", { message: "Bulk image generation failed" });
    return res.status(500).json({ success: false, message: "Bulk image generation failed" });
  }
});

router.post("/bulkImage/webhook", async (req, res) => {
  const io = getIO();
  const body = req.body;
  const { data, status, message, jobId } = body || {};
  const characterId = req.query.character_id;
  const socketId = req.query.socketId;
  const userId = req.query.userId;
  const bulkRequestId = req.query.bulkRequestId;
  try {
    if (status === "SUCCESS" && data?.images?.length > 0) {
      const uploadedUrls = [];
      for (let i = 0; i < data.images.length; i++) {
        const imageUrl = data.images[i];
        const response = await fetch(imageUrl);
        const buffer = await response.arrayBuffer();
        const fileName = `${characterId}/${Date.now()}-${i}.png`;
        let uploadError;
        let retries = 3;
        while (retries > 0) {
          const { error } = await supabaseAdmin.storage.from("messages-media").upload(fileName, Buffer.from(buffer), {
            contentType: "image/png",
            upsert: true,
          });
          if (!error) {
            uploadError = null;
            break;
          }
          uploadError = error;
          if (error.statusCode !== "403") break;
          await new Promise((resolve) => setTimeout(resolve, 1000));
          retries--;
        }
        if (uploadError) {
          throw new Error(`Failed to upload image: ${uploadError.message}`);
        }
        const { data: urlData, error: publicUrlError } = supabaseAdmin.storage
          .from("messages-media")
          .getPublicUrl(fileName);
        if (publicUrlError) throw publicUrlError;
        const publicUrl = urlData.publicUrl;
        uploadedUrls.push(publicUrl);
      }
      if (socketId) {
        io.to(socketId).emit("bulkImagesGenerated", {
          bulkRequestId,
          taskId: jobId,
          imageUrls: uploadedUrls,
          userId,
        });
        io.to(socketId).emit("done");
      } else {
        io.emit("bulkImagesGenerated", { bulkRequestId, taskId: jobId, imageUrls: uploadedUrls });
        io.emit("done");
      }
    } else {
      io.emit("imageGenerationError", {
        taskId: jobId,
        error: "image is not generated",
      });
    }
    res.status(200).json({ received: true });
  } catch (err) {
    res.status(500).json({ error: "Failed in webhook" });
  }
});
async function saveMessage({ user_id, character_id, sender_type, message_type, content, media_url }) {
  const { data, error } = await supabase.from("messages").insert([
    {
      user_id,
      character_id,
      sender_type,
      message_type,
      content,
      media_url: media_url || null,
    },
  ]);

  if (error) throw error;
  return data;
}

export default router;
