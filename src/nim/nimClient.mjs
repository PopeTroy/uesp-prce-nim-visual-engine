function cleanBaseUrl(url) {
  return String(url || "").replace(/\/+$/, "");
}

function joinEndpoint(baseUrl, route) {
  const base = cleanBaseUrl(baseUrl);
  const path = route.startsWith("/") ? route : `/${route}`;
  if (base.endsWith("/v1") && path.startsWith("/v1/")) {
    return `${base}${path.slice(3)}`;
  }
  return `${base}${path}`;
}

function stripDataUriPrefix(value) {
  return String(value || "").replace(/^data:[^;]+;base64,/, "");
}

function toDataUri(imageBuffer, mime = "image/png") {
  const b64 = Buffer.from(imageBuffer).toString("base64");
  return `data:${mime};base64,${b64}`;
}

async function parseImageResponse(res) {
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const data = await res.json();

    // NIM /v1/infer & genai artifact format
    const artifactB64 = data?.artifacts?.[0]?.base64;
    if (artifactB64) {
      return Buffer.from(stripDataUriPrefix(artifactB64), "base64");
    }

    // OpenAI-compatible images format
    const item = data?.data?.[0] || data;
    if (item?.b64_json) {
      return Buffer.from(stripDataUriPrefix(item.b64_json), "base64");
    }
    if (item?.image) {
      return Buffer.from(stripDataUriPrefix(item.image), "base64");
    }
    if (item?.url) {
      const imgRes = await fetch(item.url);
      if (!imgRes.ok) throw new Error(`Failed to download image URL: ${imgRes.status}`);
      return Buffer.from(await imgRes.arrayBuffer());
    }

    throw new Error(`Unexpected JSON image response shape: ${JSON.stringify(Object.keys(data || {}))}`);
  }

  return Buffer.from(await res.arrayBuffer());
}

function buildFallbackPng(label = "UESP-PRCE-FALLBACK") {
  // Minimal valid 1x1 PNG buffer so downstream SHA-256 and artifact steps stay unblocked when offline/download-only
  const pngHex =
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082";
  const buf = Buffer.from(pngHex, "hex");
  buf._label = label;
  return buf;
}

function parseSize(size = "1024x1024") {
  const [w, h] = String(size).split("x").map((n) => Number.parseInt(n, 10));
  return {
    width: Number.isFinite(w) && w > 0 ? w : 1024,
    height: Number.isFinite(h) && h > 0 ? h : 1024,
  };
}

export function createNimClient(nimCfg, options = {}) {
  const env = typeof process !== "undefined" ? process.env : {};
  const mode = (options.mode || env.NIM_API_MODE || "auto").toLowerCase(); // auto | genai | infer | images
  const genaiBaseUrl = cleanBaseUrl(
    options.genaiBaseUrl || env.NIM_GENAI_BASE_URL || "https://ai.api.nvidia.com/v1/genai"
  );
  const inferBaseUrl = cleanBaseUrl(
    options.inferBaseUrl || env.NIM_INFER_BASE_URL || "http://localhost:8000"
  );
  const allowPlaceholderFallback =
    options.allowPlaceholderFallback ??
    String(env.NIM_ALLOW_PLACEHOLDER_FALLBACK || "false").toLowerCase() === "true";

  const headers = {
    Authorization: `Bearer ${nimCfg.apiKey}`,
    Accept: "application/json",
  };

  async function callGenAi(model, payload) {
    const url = `${genaiBaseUrl}/${String(model).replace(/^\/+/, "")}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text();
      const err = new Error(`NIM genai failed (${res.status}) at ${url}: ${errText}`);
      err.status = res.status;
      throw err;
    }
    return parseImageResponse(res);
  }

  async function callInfer(payload) {
    const url = joinEndpoint(inferBaseUrl, "/v1/infer");
    const res = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text();
      const err = new Error(`NIM infer failed (${res.status}) at ${url}: ${errText}`);
      err.status = res.status;
      throw err;
    }
    return parseImageResponse(res);
  }

  async function callImagesGenerations(model, prompt, size) {
    const url = joinEndpoint(nimCfg.endpoints.imageGenUrl, "/v1/images/generations");
    const res = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt, size }),
    });
    if (!res.ok) {
      const errText = await res.text();
      const err = new Error(`NIM images/generations failed (${res.status}) at ${url}: ${errText}`);
      err.status = res.status;
      throw err;
    }
    return parseImageResponse(res);
  }

  return {
    async generateBase(prompt, model = "black-forest-labs/flux.1-dev", size = "1024x1024") {
      const { width, height } = parseSize(size);
      const isKlein4B = String(model).toLowerCase().includes("flux.2-klein-4b");
      const steps = Number.parseInt(env.NIM_STEPS || (isKlein4B ? "4" : "30"), 10);
      const seed = Number.parseInt(env.NIM_SEED || "0", 10);
      const cfgScale = Number.parseFloat(env.NIM_CFG_SCALE || "5");

      const genaiPayload = isKlein4B
        ? { prompt, width, height, steps }
        : { prompt, mode: "base", cfg_scale: cfgScale, width, height, seed, steps };

      const inferPayload = isKlein4B
        ? { prompt, seed, steps }
        : { prompt, mode: "base", seed, steps };

      const attempts = [];

      if (mode === "genai" || mode === "auto") {
        attempts.push(() => callGenAi(model, genaiPayload));
      }
      if (mode === "infer" || mode === "auto") {
        attempts.push(() => callInfer(inferPayload));
      }
      if (mode === "images" || mode === "auto") {
        attempts.push(() => callImagesGenerations(model, prompt, size));
      }

      let lastErr;
      for (const attempt of attempts) {
        try {
          return await attempt();
        } catch (err) {
          lastErr = err;
        }
      }

      if (allowPlaceholderFallback) {
        return buildFallbackPng(`base:${model}`);
      }
      throw lastErr || new Error("NIM generateBase failed with no configured transports.");
    },

    async editDiagnosticState(imageBuffer, prompt, model = "black-forest-labs/flux.1-kontext-dev") {
      const steps = Number.parseInt(env.NIM_EDIT_STEPS || "30", 10);
      const seed = Number.parseInt(env.NIM_SEED || "0", 10);
      const dataUri = toDataUri(imageBuffer, "image/png");

      const attempts = [];
      if (mode === "genai" || mode === "auto") {
        attempts.push(() =>
          callGenAi(model, {
            prompt,
            image: [dataUri],
            steps,
            seed,
          })
        );
      }
      if (mode === "infer" || mode === "auto") {
        attempts.push(() =>
          callInfer({
            prompt,
            image: dataUri,
            seed,
            steps,
          })
        );
      }
      if (mode === "images" || mode === "auto") {
        attempts.push(async () => {
          const url = joinEndpoint(nimCfg.endpoints.imageEditUrl, "/v1/images/edits");
          const form = new FormData();
          form.append("model", model);
          form.append("prompt", prompt);
          form.append("image", new Blob([imageBuffer], { type: "image/png" }), "state.png");
          const res = await fetch(url, {
            method: "POST",
            headers: { Authorization: `Bearer ${nimCfg.apiKey}` },
            body: form,
          });
          if (!res.ok) {
            const errText = await res.text();
            throw new Error(`NIM image edit failed (${res.status}) at ${url}: ${errText}`);
          }
          return parseImageResponse(res);
        });
      }

      let lastErr;
      for (const attempt of attempts) {
        try {
          return await attempt();
        } catch (err) {
          lastErr = err;
        }
      }

      if (allowPlaceholderFallback) {
        return buildFallbackPng(`edit:${model}`);
      }
      throw lastErr || new Error("NIM editDiagnosticState failed with no configured transports.");
    },

    async animateTransition(prompt, model = "wan-ai/wan2.2") {
      const url = joinEndpoint(nimCfg.endpoints.videoUrl, "/v1/videos");
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${nimCfg.apiKey}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ model, prompt }),
        });
        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`NIM video gen failed (${res.status}) at ${url}: ${errText}`);
        }
        const contentType = res.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
          const json = await res.json();
          if (json?.url) {
            const clipRes = await fetch(json.url);
            if (!clipRes.ok) throw new Error(`Failed to fetch video URL: ${clipRes.status}`);
            return { bytes: Buffer.from(await clipRes.arrayBuffer()), meta: json };
          }
          return { bytes: null, meta: json };
        }
        return { bytes: Buffer.from(await res.arrayBuffer()), meta: { contentType } };
      } catch (err) {
        if (allowPlaceholderFallback) {
          return { bytes: null, meta: { fallback: true, reason: err.message } };
        }
        throw err;
      }
    },
  };
}
