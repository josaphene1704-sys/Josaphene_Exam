/** The Convex deployment URL. `npx convex dev` writes it to .env.local. */
export function convexUrl(): string {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) throw new Error("NEXT_PUBLIC_CONVEX_URL is not set. Run `npx convex dev` once to write it to .env.local.");
  return url;
}
