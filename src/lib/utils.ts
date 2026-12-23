import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Messaggio leggibile di un errore. Quelli del database arrivano come semplici oggetti, non come Error. */
export function errorText(error: unknown, fallback = "Controlla la connessione e riprova."): string {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" && message ? message : fallback;
}
