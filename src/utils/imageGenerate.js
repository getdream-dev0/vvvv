import axios from "axios";

const ModelLabsBaseURl = "https://modelslab.com/api/";
const MODEL_LABS_KEY = process.env.MODEL_LABS_KEY;
export async function generateImage(prompt, isAnime, referenceImage, webhook = "", numImages = 1) {
  console.log(referenceImage, "image");
  const model_id = "nano-banana";
  const basePrompt = isAnime
    ? "anime aesthetic, detailed eyes, solo 1girl, digital art style different background different pose"
    : "realistic portrait, professional photography, solo 1girl different background different pose";

  const seeds = Array.from({ length: numImages }, () => Math.floor(Math.random() * 1e9));
  const url = referenceImage
    ? `${ModelLabsBaseURl}v7/images/image-to-image`
    : `${ModelLabsBaseURl}v7/images/text-to-image`;
  const tasks = await Promise.all(
    seeds.map((seed) => {
      const payload = {
        key: MODEL_LABS_KEY,
        prompt: `${prompt} ${basePrompt}`,
        negative_prompt:
          "(worst quality, low quality, normal quality:2), (deformed), (disfigured), (bad anatomy), (bad proportions), (extra limbs), (fused limbs), (missing limbs), (extra fingers), (fused fingers), (bad hands), (poorly drawn hands), (poorly drawn face), (cloned face), (long neck), (cross-eye), (deformed eyes), (mutation), (blurry), (grainy), (jpeg artifacts), (overexposed), (underexposed), (bad lighting), (asymmetry), (ugly), (duplicate person), (two people), (multiple bodies), (conjoined bodies), watermark, text, logo, signature, glitch, tiling, same background, same pose",
        model_id,
        scheduler: "DDPMScheduler",
        safety_checker: "no",
        width: "1024",
        height: "1024",
        guidance_scale: 7.5,
        num_inference_steps: "20",
        steps: "30",
        samples: "1",
        instant_response: "TRUE",
        tomesd: "yes",
        use_karras_sigmas: "yes",
        enhance_prompt: false,
        clip_skip: 1,
        base64: false,
        seed,
        init_image: referenceImage || undefined,
        init_image_2: referenceImage || undefined,
        webhook,
      };
      return axios.post(url, payload);
    })
  );

  return tasks.map((t) => t.data);
}
