import fs from "node:fs/promises";

const KEY_ENV_NAMES = [
  "NVIDIA_API_KEY",
  "NVIDIA_NIM_API_KEY",
  "NGC_API_KEY",
  "NIM_API_KEY",
];

const DEFAULT_NIM_BASE_URL = "https://integrate.api.nvidia.com/v1";

async function readSecretFile(filePath) {
  if (!filePath) return undefined;
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return raw.trim() || undefined;
  } catch {
    return undefined;
  }
}

export async function resolveNimConfig(options = {}) {
  const {
    settings = {},
    secrets = {},
    env = typeof process !== "undefined" ? process.env : {},
    secretProvider = null,
  } = options;

  const fileKey =
    settings.nvidiaApiKeyFile ||
    secrets.nvidiaApiKeyFile ||
    env.NVIDIA_API_KEY_FILE ||
    env.NVIDIA_NIM_API_KEY_FILE ||
    env.NGC_API_KEY_FILE;
  const fromSecretFile = await readSecretFile(fileKey);

  let fromProvider;
  if (typeof secretProvider === "function") {
    for (const keyName of KEY_ENV_NAMES) {
      fromProvider = await secretProvider(keyName);
      if (fromProvider) break;
    }
  }

  const fromEnv = KEY_ENV_NAMES.map((k) => env[k]).find(Boolean);

  const rawKey =
    settings.nvidiaApiKey ||
    settings.nvidiaNimApiKey ||
    settings.nimApiKey ||
    secrets.NVIDIA_API_KEY ||
    secrets.NVIDIA_NIM_API_KEY ||
    secrets.NGC_API_KEY ||
    fromSecretFile ||
    fromProvider ||
    fromEnv;

  if (!rawKey) {
    throw new Error(
      "Missing NVIDIA API key. Set NVIDIA_API_KEY in GitHub Actions secrets / env, secrets.*, *_FILE, or settings.nvidiaApiKey."
    );
  }

  const source =
    settings.nvidiaApiKey || settings.nvidiaNimApiKey || settings.nimApiKey
      ? "settings"
      : secrets.NVIDIA_API_KEY ||
          secrets.NVIDIA_NIM_API_KEY ||
          secrets.NGC_API_KEY ||
          fromSecretFile ||
          fromProvider
        ? "secrets"
        : "env";

  return {
    apiKey: String(rawKey).trim(),
    source,
    endpoints: {
      imageGenUrl: (
        settings.imageGenUrl ||
        env.NIM_IMAGE_GEN_URL ||
        DEFAULT_NIM_BASE_URL
      ).replace(/\/+$/, ""),
      imageEditUrl: (
        settings.imageEditUrl ||
        env.NIM_IMAGE_EDIT_URL ||
        DEFAULT_NIM_BASE_URL
      ).replace(/\/+$/, ""),
      videoUrl: (
        settings.videoUrl ||
        env.NIM_VIDEO_URL ||
        DEFAULT_NIM_BASE_URL
      ).replace(/\/+$/, ""),
    },
  };
}

export function redactKey(apiKey) {
  if (!apiKey || apiKey.length < 8) return "***";
  return `${apiKey.slice(0, 4)}...${apiKey.slice(-4)}`;
}
