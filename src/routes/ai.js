import express from "express";
import { authenticate } from "../../middleware/authMiddleware.js";
import { supabase, supabaseAdmin } from "../utils/supabase.js";
import { buildSystemPrompt, fetchWithRetry, hasJobProcessed, markJobAsProcessed } from "../utils/function.js";
import { getUserBalance, deductCredits } from "../utils/credits.js";
import OpenAI from "openai";
import { getIO } from "../socket.js";
import axios from "axios";
import fetch from "node-fetch";
import sharp from "sharp";
import { generateImage } from "../utils/imageGenerate.js";

const router = express.Router();
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});
const TTAPI_KEY = process.env.TTAPI_KEY;
const TTAPIBaseUrl = "https://api.ttapi.io";
const BASE_URL = process.env.BASE_URL;
const MODEL_LABS_KEY = process.env.MODEL_LABS_KEY;
const ModelLabsBaseURl = "https://modelslab.com/api/";

async function saveMessage({ user_id, character_id, sender_type, message_type, content, media_url }) {
  const { data, error } = await supabase
    .from("messages")
    .insert([
      {
        user_id,
        character_id,
        sender_type,
        message_type,
        content,
        media_url: media_url || null,
      },
    ])
    .select("id")
    .single();

  if (error) throw error;
  return data.id;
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

    const chatHistory = (history || [])
      .filter((msg) => msg.content != null)
      .map((msg) => ({
        role: msg.sender_type === "user" ? "user" : "assistant",
        content: String(msg.content),
      }));

    const messages = [
      {
        role: "system",
        content: buildSystemPrompt(character) || "You are roleplaying.",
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
    const charMessageId = await saveMessage({
      user_id: userId,
      character_id,
      sender_type: "character",
      message_type: "text",
      content: fullResponse,
    });
    io.to(socketId).emit("message_saved", {
      sender_type: "character",
      messageId: charMessageId,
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

    const cleanMessage = prompt.replace(/^send me a photo\s*/i, "");

    const responses = await generateImage(cleanMessage, isAnime, referenceImage, webhookConfigEndpoint);
    for (const resp of responses) {
      if (resp?.status === "success") {
        const balance = await deductCredits(userId, toDeductAmount, "image generated");
        io.to(socketId).emit("balance", balance);

        return res.status(200).json({
          success: true,
          balance,
          message: "Image is generating.",
        });
      }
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
  const { status, output } = body || {};

  const characterId = req.query.character_id;
  const socketId = req.query.socketId;
  const userId = req.query.userId;

  try {
    if (status === "success" && output?.length > 0) {
      const finalImageUrl = output[0];

      const response = await fetchWithRetry(finalImageUrl);
      const buffer = await response.arrayBuffer();

      const fileName = `${characterId}/${Date.now()}.png`;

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
      if (publicUrlError) throw publicUrlError;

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
          imageUrl: publicUrl,
          userId,
        });
        io.to(socketId).emit("done");
      } else {
        io.emit("imageGenerated", { imageUrl: publicUrl });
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
      io.emit("imageGenerationError", { error: "Image not generated" });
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
    if (currentBalance < toDeductAmount) {
      return res.status(402).json({ success: false, error: "Insufficient credits" });
    }

    const cleanMessage = prompt.replace(/^send me a photo\s*/i, "").replace(/^send me photo\s*/i, "");
    const allImages = [];
    const uploadedUrls = [];

    const responses = await generateImage(
      cleanMessage + "different position, different dress",
      isAnime,
      referenceImage,
      "",
      numImages
    );
    responses.forEach((res) => {
      if (res?.status === "success" || res?.status === "processing") {
        allImages.push(res.output[0]);
      }
    });

    for (let i = 0; i < allImages.length; i++) {
      const imageUrl = allImages[i];
      const response = await fetchWithRetry(imageUrl);
      const buffer = await response.arrayBuffer();
      const fileName = `${character_id}/${Date.now()}-${i}.png`;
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

    const balance = await deductCredits(userId, toDeductAmount, `${numImages} bulk images queued`);
    io.to(socketId).emit("balance", balance);

    return res.status(200).json({
      success: true,
      imageUrls: allImages,
      balance,
      message: `Bulk Images Generated`,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ success: false, message: "Bulk image generation failed" });
  }
});

router.post("/tts", authenticate, async (req, res) => {
  const io = getIO();
  const toDeductAmount = 2;
  const userId = req.user.sub;
  const { messageId, socketId } = req.body;

  const DEFAULT_VOICE_ID = "21m00Tcm4TlvDq8ikWAM"; // Replace with your preferred voice

  if (!messageId) {
    return res.status(400).json({
      success: false,
      error: "Missing required field: messageId",
    });
  }

  try {
    const { data: message, error: messageError } = await supabase
      .from("messages")
      .select(
        `
    id,
    content,
    audio_url,
    character:characters (
      id,
      voice_id
    )
  `
      )
      .eq("id", messageId)
      .single();

    if (messageError || !message?.content) {
      console.log(messageError, "erro");
      throw new Error("Message not found");
    }
    const voiceId = message.character?.voice_id || DEFAULT_VOICE_ID;
    // 2. Return cached audio if exists
    if (message.audio_url) {
      return res.json({
        success: true,
        audioUrl: message.audio_url,
        cached: true,
      });
    }

    // 3. Check balance
    const currentBalance = await getUserBalance(userId);
    if (currentBalance < toDeductAmount) {
      return res.status(402).json({ error: "Insufficient credits" });
    }

    const payload = {
      key: MODEL_LABS_KEY,
      model_id: "eleven_multilingual_v2",
      voice_id: voiceId,
      prompt: message.content,
    };
    // 4. Generate TTS
    const response = await axios.post(`${ModelLabsBaseURl}v7/voice/text-to-speech`, payload);

    if (response.data.status !== "success" || !response.data.output?.length) {
      throw new Error("TTS generation failed");
    }

    const audioUrl = response.data.output[0];
    const audioResp = await axios.get(audioUrl, { responseType: "arraybuffer" });
    const fileName = `tts/${userId}/${messageId}.mp3`;
    await supabaseAdmin.storage.from("messages-audio").upload(fileName, audioResp.data, {
      contentType: "audio/mpeg",
      upsert: false,
    });
    const { data: urlData } = supabaseAdmin.storage.from("messages-audio").getPublicUrl(fileName);
    const finalAudioUrl = urlData.publicUrl;

    // 7. Deduct credits
    const balance = await deductCredits(userId, toDeductAmount, "audio generated");

    // 8. Update existing message with audio URL
    const { data: updatedMessage, error: updateError } = await supabase
      .from("messages")
      .update({ audio_url: finalAudioUrl })
      .eq("id", messageId)
      .select()
      .single();

    if (updateError) {
      throw new Error(`Failed to update message: ${updateError.message}`);
    }
    io.to(socketId).emit("balance", balance);
    res.json({
      success: true,
      audioUrl: finalAudioUrl,
      balance,
      cached: false,
      updatedMessage,
    });
  } catch (error) {
    res.status(500).json({
      error: error.message,
      success: false,
    });
  }
});

router.post("/generate-video", authenticate, async (req, res) => {
  const io = getIO();
  const toDeductAmount = 15;
  const userId = req.user.sub;
  const { referenceImage, socketId, character_id, prompt } = req.body;

  try {
    const currentBalance = await getUserBalance(userId);
    if (currentBalance < toDeductAmount) {
      return res.status(402).json({ success: false, error: "Insufficient credits" });
    }

    let cleanMessage = "";
    if (prompt) {
      await saveMessage({
        user_id: userId,
        character_id,
        sender_type: "user",
        message_type: "text",
        content: prompt,
      });
      cleanMessage = prompt.replace(/^send me a video\s*/i, "");
    }

    let imageUrl = referenceImage;
    if (prompt) {
      const imageResponses = await generateImage(cleanMessage, false, referenceImage);
      imageResponses.forEach((resp) => {
        if (resp?.status === "success" && resp.output?.[0]) {
          imageUrl = resp.output[0];
        }
      });
    }

    const webhookConfigEndpoint = `${BASE_URL}chat/video/webhook?character_id=${encodeURIComponent(
      character_id
    )}&socketId=${encodeURIComponent(socketId)}&userId=${encodeURIComponent(userId)}`;

    const basePrompt = `
      Cinematic animation of this image, with smooth zoom-in and subtle camera movement,
      highly detailed, ultra-realistic lighting and shadows, dynamic cinematic style,
      slight motion blur, vivid colors, epic composition
    `;

    const payload = {
      model_id: "seedance-i2v",
      init_image: imageUrl,
      prompt: basePrompt + cleanMessage,
      key: MODEL_LABS_KEY,
      enhance_prompt: "yes",
      output_type: "mp4",
      instant_response: "TRUE",
      webhook: webhookConfigEndpoint,
    };

    const response = await axios.post(`${ModelLabsBaseURl}v7/video-fusion/image-to-video`, payload);
    const data = response.data;

    if (data?.status === "success" || data?.status === "processing") {
      const balance = await deductCredits(userId, toDeductAmount, "video generated");
      io.to(socketId).emit("balance", balance);
      return res.status(200).json({
        success: true,
        balance,
        message: "Video is generating.",
      });
    }

    io.to(socketId).emit("videoGenerationError", { message: "Video not generated" });
    return res.status(500).json({ success: false, message: "Video not generated" });
  } catch (error) {
    io.to(socketId).emit("videoGenerationError", { message: "Video not generated" });
    return res.status(500).json({ success: false, message: "Video not generated" });
  }
});

router.post("/video/webhook", async (req, res) => {
  const io = getIO();
  const body = req.body;
  const { status, output, id: jobId, meta } = body || {};
  const characterId = req.query.character_id;
  const socketId = req.query.socketId;
  const userId = req.query.userId;

  res.status(200).json({ received: true, status });

  if (status !== "success") {
    console.log(`Webhook job ${jobId} not ready yet: ${status}`);
    return;
  }

  try {
    const alreadyProcessed = await hasJobProcessed(jobId);
    if (alreadyProcessed) {
      console.log(`Webhook job ${jobId} already processed. Skipping.`);
      return;
    }

    const videoUrl = output?.[0];
    if (!videoUrl) throw new Error("No video output received");

    await markJobAsProcessed(jobId, status);
    const response = await fetch(videoUrl);
    if (!response.ok) throw new Error(`Failed to fetch video: ${response.statusText}`);
    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const fileName = `${characterId}/${Date.now()}.mp4`;
    const { error: uploadError } = await supabaseAdmin.storage.from("messages-media").upload(fileName, buffer, {
      contentType: "video/mp4",
      upsert: true,
    });

    if (uploadError) throw uploadError;

    const { data: urlData } = supabaseAdmin.storage.from("messages-media").getPublicUrl(fileName);

    const publicUrl = urlData.publicUrl;
    await saveMessage({
      user_id: userId,
      character_id: characterId,
      sender_type: "character",
      message_type: "video",
      media_url: publicUrl,
      content: null,
    });

    io.to(socketId).emit("videoGenerated", {
      taskId: jobId,
      videoUrl: publicUrl,
      userId,
      meta,
    });
    io.to(socketId).emit("done");
  } catch (err) {
    console.error("Webhook error:", err);
    io.to(socketId).emit("videoGenerationError", {
      taskId: jobId,
      error: err.message,
    });
  }
});

router.post("/create-character/webhook", async (req, res) => {
  const io = getIO();
  const { id: jobId, status, output } = req.body || {};
  const characterId = req.query.character_id;
  const socketId = req.query.socketId;
  const userId = req.query.userId;

  try {
    if (status === "success" && Array.isArray(output) && output.length > 0) {
      const uploadedUrls = [];
      const trainingUrl = [];
      const resizedRecords = [];
      const bodyRecords = [];

      for (let i = 0; i < output.length; i++) {
        const imageUrl = output[i];
        const response = await fetchWithRetry(imageUrl);
        const buffer = await response.arrayBuffer();

        const basePath = `${characterId}/${Date.now()}-${i}`;

        const thumbnailBuffer = await sharp(buffer).resize(150, 150).png().toBuffer();
        const mobileBuffer = await sharp(buffer).resize(512, 512).png().toBuffer();
        const desktopBuffer = await sharp(buffer).resize(1200, 1600).png().toBuffer();

        const uploadFile = async (path, fileBuffer) => {
          const { error } = await supabaseAdmin.storage
            .from("messages-media")
            .upload(path, fileBuffer, { contentType: "image/png", upsert: true });

          if (error) throw error;

          return supabaseAdmin.storage.from("messages-media").getPublicUrl(path).data.publicUrl;
        };

        const defaultUrl = await uploadFile(`${basePath}-default.png`, buffer);
        const thumbnailUrl = await uploadFile(`${basePath}-thumbnail.png`, thumbnailBuffer);
        const mobileUrl = await uploadFile(`${basePath}-mobile.png`, mobileBuffer);
        const desktopUrl = await uploadFile(`${basePath}-desktop.png`, desktopBuffer);

        uploadedUrls.push(defaultUrl);
        trainingUrl.push(mobileUrl);
        trainingUrl.push(defaultUrl);

        resizedRecords.push({
          character_id: characterId,
          default_url: defaultUrl,
          thumbnail: thumbnailUrl,
          high_resolution_thumbnail: thumbnailUrl,
          mobile_image: mobileUrl,
          high_resolution_mobile_image: mobileUrl,
          desktop_image: desktopUrl,
          high_resolution_desktop_image: desktopUrl,
        });

        bodyRecords.push({
          character_id: characterId,
          image_url: defaultUrl,
        });
      }

      await supabase
        .from("characters")
        .update({ white_desktop_premium_model_experiment_image: uploadedUrls[0] })
        .eq("id", characterId);

      if (resizedRecords.length > 0) {
        await supabase.from("resized_images").insert(resizedRecords);
      }

      if (bodyRecords.length > 0) {
        await supabase.from("body_images").insert(bodyRecords);
      }

      if (socketId) {
        io.to(socketId).emit("newCharacterImageGenerated", {
          taskId: jobId,
          imageUrls: uploadedUrls,
          characterId,
          userId,
        });
      } else {
        io.emit("newCharacterImageGeneratedError", { taskId: jobId, imageUrls: uploadedUrls });
      }

      res.status(200).json({ received: true });
    } else {
      io.emit("newCharacterImageGeneratedError", { taskId: jobId, error: "image is not generated" });
      res.status(200).json({ received: true });
    }
  } catch (err) {
    console.error("❌ Webhook error:", err);
    res.status(500).json({ error: "Failed in webhook" });
  }
});

export default router;
