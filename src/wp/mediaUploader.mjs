import fs from "node:fs/promises";
import path from "node:path";

function buildAuthHeader({ wpUsername, wpAppPassword, wpBearerToken }) {
  if (wpBearerToken) {
    return `Bearer ${wpBearerToken.trim()}`;
  }
  if (wpUsername && wpAppPassword) {
    const token = Buffer.from(`${wpUsername.trim()}:${wpAppPassword.trim()}`).toString("base64");
    return `Basic ${token}`;
  }
  return null;
}

export async function uploadMediaToWordPress(filePath, options = {}) {
  const {
    wpBaseUrl,
    wpUsername,
    wpAppPassword,
    wpBearerToken,
    mimeType = "application/octet-stream",
    title,
    altText = "",
    caption = "",
    sha256 = "",
  } = options;

  const auth = buildAuthHeader({ wpUsername, wpAppPassword, wpBearerToken });
  if (!wpBaseUrl || !auth) {
    return { skipped: true, reason: "Missing WP_BASE_URL or WP credentials" };
  }

  const base = wpBaseUrl.replace(/\/+$/, "");
  const fileName = path.basename(filePath);
  const bytes = await fs.readFile(filePath);

  const res = await fetch(`${base}/wp-json/wp/v2/media`, {
    method: "POST",
    headers: {
      Authorization: auth,
      "Content-Type": mimeType,
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
    body: bytes,
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`WordPress media upload failed (${res.status}) for ${fileName}: ${errBody}`);
  }

  const media = await res.json();

  if (media?.id && (title || altText || caption || sha256)) {
    await fetch(`${base}/wp-json/wp/v2/media/${media.id}`, {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: title || fileName,
        alt_text: altText,
        caption: sha256 ? `${caption} | sha256:${sha256}`.trim() : caption,
      }),
    }).catch(() => null);
  }

  return {
    skipped: false,
    id: media.id,
    sourceUrl: media.source_url,
    mimeType: media.mime_type,
    fileName,
  };
}
