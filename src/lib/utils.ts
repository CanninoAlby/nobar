import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[idx]}`;
}

export function formatClock(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export interface ParsedInvite {
  roomCode?: string;
  password?: string;
  serverUrl?: string;
}

export function parseInviteInput(raw: string): ParsedInvite {
  const trimmed = raw.trim();
  if (!trimmed) return {};

  if (trimmed.toLowerCase().startsWith("nobar://")) {
    try {
      const url = new URL(trimmed);
      const code = url.searchParams.get("code")?.trim().toUpperCase();
      const password = url.searchParams.get("password") ?? undefined;
      const serverUrl = url.searchParams.get("server") ?? undefined;
      return {
        roomCode: code && code.length >= 4 ? code.slice(0, 8) : undefined,
        password,
        serverUrl,
      };
    } catch {
      return {};
    }
  }

  const codeMatch = trimmed.match(/\b(?:code|room)\s*[:=]\s*([A-Za-z0-9]{4,8})\b/i);
  const passMatch = trimmed.match(/\b(?:pass(?:word)?)\s*[:=]\s*(\S+)/i);
  const serverMatch = trimmed.match(/\b(wss?:\/\/\S+)/i);
  if (codeMatch || passMatch || serverMatch) {
    return {
      roomCode: codeMatch?.[1]?.toUpperCase(),
      password: passMatch?.[1],
      serverUrl: serverMatch?.[1],
    };
  }

  return { roomCode: trimmed.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) };
}
