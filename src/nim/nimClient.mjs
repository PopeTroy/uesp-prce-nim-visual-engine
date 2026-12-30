function cleanBaseUrl(url) {
  return String(url || "").replace(/\/+$/, "");
}

function joinEndpoint(baseUrl, route) {
  const base = cleanBaseUrl(baseUrl);
  const routePath = route.startsWith("/") ? route : `/${route}`;
  if (base.endsWith("/v1") && routePath.startsWith("/v1/")) {
    return `${base}${routePath.slice(3)}`;
  }
  return `${base}${routePath}`;
}

function stripDataUriPrefix(value) {
  return String(value || "").replace(/^data:[^;]+;base64,/, "");
}

function toDataUri(imageBuffer, mime = "image/png") {
  const b64 = Buffer.from(imageBuffer).toString("base64");
  return `data:${mime};base64,${b64}`;
}

function parseSize(size = "1024x1024") {
  const [w, h] = String(size).split("x").map((n) => Number.parseInt(n, 10));
  return {
    width: Number.isFinite(w) && w > 0 ? w : 1024,
    height: Number.isFinite(h) && h > 0 ? h : 1024,
  };
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildDiagnosticFallback(prompt = "UESP PRCE", reason = "fallback", stage = "base") {
  const pngHex =
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082";
  const bytes = Buffer.from(pngHex, "hex");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="576">
    <rect width="100%" height="100%" fill="#0f111a"/>
    <text x="48" y="96" fill="#bc13fe" font-size="36" font-family="monospace">UESP PRCE FALLBACK FRAME (${escapeXml(stage)})</text>
    <text x="48" y="160" fill="#ffffff" font-size="24" font-family="monospace">${escapeXml(prompt.slice(0, 90))}</text>
    <text x="48" y="220" fill="#9aa4b2" font-size="18" font-family="monospace">Reason: ${escapeXml(reason.slice(0, 120))}</text>
  </svg>`;
  return { bytes, svg: Buffer.from(svg, "utf8") };
}

async function parseImageResponse(res) {
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const data = await res.json();

    const artifactB64 = data?.artifacts?.[0]?.base64;
    if (artifactB64) {
      return Buffer.from(stripDataUriPrefix(artifactB64), "base64");
    }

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

    throw new Error(`Unexpected JSON image response keys: ${JSON.stringify(Object.keys(data || {}))}`);
  }

  return Buffer.from(await res.arrayBuffer());
}

export function createNimClient(nimCfg, options = {}) {
  const env = typeof process !== "undefined" ? process.env : {};
  const openRouterKey = options.openRouterApiKey || env.OPENROUTER_API_KEY || "";
  const openRouterBaseUrl = cleanBaseUrl(
    options.openRouterBaseUrl || env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1"
  );
  const openRouterGenModel =
    options.openRouterGenModel || env.OPENROUTER_GEN_MODEL || "black-forest-labs/flux.2-pro";
  const openRouterEditModel =
    options.openRouterEditModel || env.OPENROUTER_EDIT_MODEL || "black-forest-labs/flux.2-pro";

  const genaiBaseUrl = cleanBaseUrl(
    options.genaiBaseUrl || env.NIM_GENAI_BASE_URL || "https://ai.api.nvidia.com/v1/genai"
  );
  const inferBaseUrl = cleanBaseUrl(options.inferBaseUrl || env.NIM_INFER_BASE_URL || "");
  const videoBaseUrl = cleanBaseUrl(
    options.videoBaseUrl || env.NIM_VIDEO_URL || nimCfg.endpoints?.videoUrl || ""
  );

  const strictRemote =
    options.strictRemote ??
    String(env.NIM_STRICT_REMOTE || "false").toLowerCase() === "true";

  async function tryOpenRouterImage(model, prompt, size, inputReferences = []) {
    if (!openRouterKey) {
      throw new Error("OPENROUTER_API_KEY not configured");
    }
    const { width, height } = parseSize(size);
    const url = `${openRouterBaseUrl}/images`;
    const body = {
      model,
      prompt,
      size: `${width}x${height}`,
    };
    if (inputReferences.length) {
      body.input_references = inputReferences;
    }

    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openRouterKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`openrouter ${res.status} @ ${url}: ${errText}`);
    }
    return parseImageResponse(res);
  }

  async function tryNvidiaGenAi(model, payload) {
    if (!nimCfg?.apiKey) {
      throw new Error("NVIDIA_API_KEY not configured");
    }
    const url = `${genaiBaseUrl}/${String(model).replace(/^\/+/, "")}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${nimCfg.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`genai ${res.status} @ ${url}: ${errText}`);
    }
    return parseImageResponse(res);
  }

  async function tryNvidiaInfer(payload) {
    if (!inferBaseUrl) {
      throw new Error("NIM_INFER_BASE_URL not configured");
    }
    const url = joinEndpoint(inferBaseUrl, "/v1/infer");
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${nimCfg.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`infer ${res.status} @ ${url}: ${errText}`);
    }
    return parseImageResponse(res);
  }

  return {
    mode: openRouterKey ? "openrouter-primary" : "nim-fallback",

    async generateBase(prompt, model = "black-forest-labs/flux.1-dev", size = "1024x1024") {
      const errors = [];
      const { width, height } = parseSize(size);

      // 1. OpenRouter Images API (primary when OPENROUTER_API_KEY is set)
      if (openRouterKey) {
        try {
          const bytes = await tryOpenRouterImage(openRouterGenModel, prompt, size);
          return { bytes, svg: null, source: "openrouter", modelUsed: openRouterGenModel, error: null };
        } catch (e) {
          errors.push(e.message);
        }
      }

      // 2. Self-hosted NIM /v1/infer (if configured)
      if (inferBaseUrl) {
        try {
          const bytes = await tryNvidiaInfer({
            prompt,
            mode: "base",
            cfg_scale: Number.parseFloat(env.NIM_CFG_SCALE || "5"),
            width,
            height,
            seed: Number.parseInt(env.NIM_SEED || "0", 10),
            steps: Number.parseInt(env.NIM_STEPS || "50", 10),
          });
          return { bytes, svg: null, source: "infer", modelUsed: model, error: null };
        } catch (e) {
          errors.push(e.message);
        }
      }

      // 3. Hosted NVIDIA genai (kept as secondary fallback; many FLUX slugs are 410 EOL)
      try {
        const bytes = await tryNvidiaGenAi(model, {
          prompt,
          mode: "base",
          cfg_scale: Number.parseFloat(env.NIM_CFG_SCALE || "5"),
          width,
          height,
          seed: Number.parseInt(env.NIM_SEED || "0", 10),
          steps: Number.parseInt(env.NIM_STEPS || "50", 10),
        });
        return { bytes, svg: null, source: "genai", modelUsed: model, error: null };
      } catch (e) {
        errors.push(e.message);
      }

      const combinedError = errors.join(" | ") || "No reachable image endpoint";
      if (strictRemote) {
        throw new Error(`generateBase failed: ${combinedError}`);
      }

      const fallback = buildDiagnosticFallback(prompt, combinedError, "base");
      return {
        bytes: fallback.bytes,
        svg: fallback.svg,
        source: "fallback",
        modelUsed: openRouterKey ? openRouterGenModel : model,
        error: combinedError,
      };
    },

    async editDiagnosticState(imageBuffer, prompt, model = "black-forest-labs/flux-3-image-klein") {
      const errors = [];
      const dataUri = toDataUri(imageBuffer, "image/png");

      if (openRouterKey) {
        try {
          const bytes = await tryOpenRouterImage(openRouterEditModel, prompt, "1024x1024", [
            dataUri,
          ]);
          return { bytes, svg: null, source: "openrouter", modelUsed: openRouterEditModel, error: null };
        } catch (e) {
          errors.push(e.message);
        }
      }

      if (inferBaseUrl) {
        try {
          const bytes = await tryNvidiaInfer({
            prompt,
            image: dataUri,
            seed: Number.parseInt(env.NIM_SEED || "0", 10),
            steps: Number.parseInt(env.NIM_EDIT_STEPS || "50", 10),
          });
          return { bytes, svg: null, source: "infer", modelUsed: model, error: null };
        } catch (e) {
          errors.push(e.message);
        }
      }

      try {
        const bytes = await tryNvidiaGenAi(model, {
          prompt,
          image: [dataUri],
          width: 1024,
          height: 1024,
          steps: Number.parseInt(env.NIM_EDIT_STEPS || "50", 10),
        });
        return { bytes, svg: null, source: "genai", modelUsed: model, error: null };
      } catch (e) {
        errors.push(e.message);
      }

      const combinedError = errors.join(" | ") || "No reachable image edit endpoint";
      if (strictRemote) {
        throw new Error(`editDiagnosticState failed: ${combinedError}`);
      }

      const fallback = buildDiagnosticFallback(prompt, combinedError, "edit");
      return {
        bytes: fallback.bytes,
        svg: fallback.svg,
        source: "fallback",
        modelUsed: openRouterKey ? openRouterEditModel : model,
        error: combinedError,
      };
    },

    async animateTransition(prompt, model = "wan-ai/wan2.2") {
      if (!videoBaseUrl || videoBaseUrl.includes("integrate.api.nvidia.com")) {
        return {
          bytes: null,
          meta: { source: "skipped", fallback: true, reason: "No dedicated video NIM endpoint" },
        };
      }
      const url = joinEndpoint(videoBaseUrl, "/v1/videos");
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
          throw new Error(`video ${res.status} @ ${url}`);
        }
        const contentType = res.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
          const json = await res.json();
          if (json?.url) {
            const clipRes = await fetch(json.url);
            if (clipRes.ok) {
              return {
                bytes: Buffer.from(await clipRes.arrayBuffer()),
                meta: { ...json, source: "remote" },
              };
            }
          }
          return { bytes: null, meta: { ...json, source: "remote" } };
        }
        return {
          bytes: Buffer.from(await res.arrayBuffer()),
          meta: { contentType, source: "remote" },
        };
      } catch (err) {
        if (strictRemote) throw err;
        return { bytes: null, meta: { source: "fallback", fallback: true, reason: err.message } };
      }
    },
  };
}
