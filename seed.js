import { supabase } from "./src/utils/supabase.js";
import fs from "fs";

async function insertDataFromFile() {
  const jsonData = JSON.parse(fs.readFileSync("./data.json", "utf-8"));

  for (const character of jsonData) {
    const {
      firstName,
      lastName,
      age,
      description,
      isAnime,
      isNew,
      isPremium,
      hasVideo,
      premiumModelExperimentDescription,
      whiteDesktopPremiumModelExperimentImage,
      whiteMobilePremiumModelExperimentImage,
      darkDesktopPremiumModelExperimentImage,
      darkMobilePremiumModelExperimentImage,
      videoCover,
      resizedImages,
      bodyImages,
    } = character;

    // Insert into characters table
    const { data: insertedCharacter, error: characterError } = await supabase
      .from("characters")
      .insert({
        first_name: firstName,
        last_name: lastName,
        age,
        description,
        is_anime: isAnime,
        is_new: isNew,
        is_premium: isPremium,
        has_video: hasVideo,
        premium_model_experiment_description: premiumModelExperimentDescription,
        white_desktop_premium_model_experiment_image: whiteDesktopPremiumModelExperimentImage,
        white_mobile_premium_model_experiment_image: whiteMobilePremiumModelExperimentImage,
        dark_desktop_premium_model_experiment_image: darkDesktopPremiumModelExperimentImage,
        dark_mobile_premium_model_experiment_image: darkMobilePremiumModelExperimentImage,
        video_mobile: videoCover?.mobile ?? null,
        video_desktop: videoCover?.desktop ?? null,
      })
      .select()
      .single();

    if (characterError || !insertedCharacter) {
      console.error(`❌ Error inserting character ${firstName} ${lastName}:`, characterError);
      continue;
    }

    const characterId = insertedCharacter.id;

    // Insert resized images
    if (resizedImages?.length > 0) {
      const resizedImageRecords = resizedImages.map((img) => ({
        character_id: characterId,
        default_url: img.default,
        thumbnail: img.thumbnail,
        high_resolution_thumbnail: img.highResolutionThumbnail,
        mobile_image: img.mobileImage,
        high_resolution_mobile_image: img.highResolutionMobileImage,
        desktop_image: img.desktopImage,
        high_resolution_desktop_image: img.highResolutionDesktopImage,
      }));

      const { error: imageError } = await supabase.from("resized_images").insert(resizedImageRecords);

      if (imageError) {
        console.error(`❌ Error inserting images for ${firstName} ${lastName}:`, imageError);
      }
    }

    // Insert body images
    if (bodyImages?.length > 0) {
      const bodyImageRecords = bodyImages.map((url) => ({
        character_id: characterId,
        image_url: url,
      }));

      const { error: bodyError } = await supabase.from("body_images").insert(bodyImageRecords);

      if (bodyError) {
        console.error(`❌ Error inserting body images for ${firstName} ${lastName}:`, bodyError);
      }
    }

    console.log(`✅ Successfully inserted ${firstName} ${lastName}`);
  }
}

insertDataFromFile();
