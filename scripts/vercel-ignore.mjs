// Vercel's Ignored Build Step (vercel.json "ignoreCommand", ADR-34, issue #61).
// Exit 1 = build, exit 0 = skip. Build only production: a merge to main, or `vercel deploy --prod`.
// Other branches are skipped, because previews have no Convex deploy key yet.
// It prints what it sees, so the Vercel build log shows why a build ran or was skipped.
const env = process.env.VERCEL_ENV ?? "";
const target = process.env.VERCEL_TARGET_ENV ?? "";
const branch = process.env.VERCEL_GIT_COMMIT_REF ?? "";

const build = env === "production" || target === "production" || branch === "main";
console.log(`vercel-ignore: VERCEL_ENV=${env} VERCEL_TARGET_ENV=${target} branch=${branch} -> ${build ? "build" : "skip"}`);
process.exit(build ? 1 : 0);
