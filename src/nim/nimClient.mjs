function joinEndpoint(baseUrl, route) {
  const cleanBase = String(baseUrl || "").replace(/\/+$/, "");
  const cleanRoute = route.startsWith("/") ? route : `/${route}`;
  if (cleanBase.endsWith("/v1") && cleanRoute.startsWith("/v1/")) {
    return `${cleanBase}${cleanRoute.slice(3)}`;
  }
  return `${cleanBase}${cleanRoute}`;
}

async function parseImageResponse(res) {
  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const data = await res.json();
    const item = data?.data?.[0] || data;
    if (item?.b64_json) {
      return Buffer.from(item.b64_json, "base64");
    }
    if (item?.url) {
      const imgRes = await fetch(item.url);
      if (!imgRes.ok) throw new Error(`Failed to download image URL: ${imgRes.status}`);
      return Buffer.from(await imgRes.arrayBuffer());
    }
    throw new Error("Unexpected JSON image response shape from NIM.");
  }
  return Buffer.from(await res.arrayBuffer());
}

export function createNimClient(nimCfg) {
  const headers = {
    Authorization: `Bearer ${nimCfg.apiKey}`,
  };

  return {
    async generateBase(prompt, model = "black-forest-labs/flux.1-dev", size = "1024x1024") {
      const url = joinEndpoint(nimCfg.endpoints.imageGenUrl, "/v1/images/generations");
      const res = await fetch(url, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ model, prompt, size }),
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`NIM image gen failed (${res.status}) at ${url}: ${errText}`);
      }
      return parseImageResponse(res);
    },

    async editDiagnosticState(imageBuffer, prompt, model = "black-forest-labs/flux.1-kontext-dev") {
      const url = joinEndpoint(nimCfg.endpoints.imageEditUrl, "/v1/images/edits");
      const form = new FormData();
      form.append("model", model);
      form.append("prompt", prompt);
      form.append("image", new Blob([imageBuffer], { type: "image/png" }), "state.png");

      const res = await fetch(url, {
        method: "POST",
        headers,
        body: form,
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`NIM image edit failed (${res.status}) at ${url}: ${errText}`);
      }
      return parseImageResponse(res);
    },

    async animateTransition(prompt, model = "wan-ai/wan2.2") {
      const url = joinEndpoint(nimCfg.endpoints.videoUrl, "/v1/videos");
      const res = await fetch(url, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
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
    },
  };
}
