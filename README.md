# shAIder

Text-to-shader generator: describe a material and a scene in plain words, an AI writes the GLSL shaders, and they render live in a 3D viewport.

**Live:** https://shader.lipu.dev/

## Features
- **Text-to-shader and text-to-scene:** separate prompts for the material and the scene layout; *Generate* starts fresh, *Refine* edits the current result.
- **Live editors:** tweak the generated vertex/fragment shaders and the scene JSON by hand.
- **Dynamic parameters:** sliders are inferred from the shader's uniforms.
- **3D viewport:** rotatable scene with Sphere, Box, Plane and Torus objects; texture library.
- **Auto-fix:** compilation errors are sent back to the model and retried (up to 5 times).
- **Export:** download the result as a standalone HTML file.

## Architecture
```
Browser (React + Three.js)
   │  GraphQL mutation `generateShader` (AppSync, public API key)
   ▼
AWS Lambda (amplify/functions/generate-shader)
   │  InvokeModel
   ▼
Amazon Bedrock — Claude Haiku 5.5 (EU inference profile eu.anthropic.claude-haiku-5-5)
```
- **Frontend:** React 19, Three.js, @react-three/fiber, Zustand, CodeMirror, Tailwind CSS (Vite).
- **Backend:** AWS Amplify Gen2 (`amplify/`): AppSync + one Lambda. Shared request validation and prompt building live in `api/shader-core.js`.
- **Hosting:** AWS Amplify Hosting, auto-deployed from `main`; custom domain `shader.lipu.dev` (DNS in Cloudflare, DNS-only).

### Security notes
- The AppSync API uses a **public API key**, which is embedded in the frontend bundle by design (anyone can read it). It only allows calling `generateShader` and `ping`; it grants no access to other AWS resources.
- The key expires after 365 days; every deployment renews the expiry.
- The Lambda enforces input limits (prompt 2000, scene description 4000, shader 20 000 characters), ignores any client-supplied model ID, and may call only the one Bedrock model.
- Rate limiting: 60 requests per hour per client IP and 3000 per day overall, counted in a DynamoDB table (`RATE_LIMIT_TABLE`, TTL-expired). Over the limit the API returns "Rate limit exceeded". If the limiter itself is unreachable the request is let through and a warning is logged.

## Local development
Requirements: Node.js 24 (what CI uses; 20+ works).

```bash
npm install
npm run dev              # frontend at http://localhost:5173
```
Without Amplify outputs the app falls back to a local API server:
```bash
node api/local-server.js # needs AWS credentials with Bedrock access (or OPENROUTER_API_KEY as a local-only fallback)
```

| Command | What it does |
|---|---|
| `npm run build` | type-check and production build |
| `npm test` | unit tests (Vitest) |
| `npm run lint` | ESLint, zero warnings allowed |
| `npx playwright test` | end-to-end tests |

## Deployment
### Google Cloud + GitHub Pages (replacing Amplify)
The app is moving from AWS to Google Cloud project `lipu-main`:
```
Browser (React + Three.js, GitHub Pages: shader.lipu.dev)
   │  POST /api/generate-shader (CORS: shader.lipu.dev only)
   ▼
Cloud Run service shaider-api (server/, europe-west1)
   │  generateContent, keyless as the service account
   ▼
Vertex AI — Gemini 3.5 Flash
```
- **API:** `server/index.js` (Express) reuses `api/shader-core.js` for validation, prompts and JSON parsing. Deploy with `server/deploy.sh`.
- **Rate limiting:** 60 requests per hour per client (IPv4 address or IPv6 /64) and 500 per day overall, counted in Firestore (collection `ratelimit`, TTL on `expiresAt`). The client address is the last `X-Forwarded-For` entry, which Google's front end appends. At most 2 instances run. Override with `RATE_PER_IP_PER_HOUR` / `RATE_PER_DAY`.
- **Site:** `.github/workflows/pages.yml` builds with `VITE_API_BASE` set to the Cloud Run URL and publishes to GitHub Pages on every push to `main`.
- **Cutover:** point the Cloudflare `shader` CNAME at `komapc.github.io` (DNS only). Rollback: point it back at the Amplify CloudFront domain.

### AWS Amplify (until the cutover)
Pushing to `main` triggers an Amplify build (`amplify.yml`): backend via `ampx pipeline-deploy`, then the frontend. The Amplify app uses a service role (`amplify-shaider-service-role`) so the pipeline can read CDK bootstrap parameters.

Optional environment variable for the Lambda: `BEDROCK_MODEL_ID` (override the model). The Lambda runs on Node.js 22 and talks to Bedrock only.

## CI
GitHub Actions (`.github/workflows/ci.yml`) runs on every push to `main` and on pull requests: install, lint, unit tests, build, Playwright e2e. It does not deploy; Amplify does.

## Roadmap
- [x] UI and 3D scene
- [x] Bedrock integration, refine and auto-fix
- [x] Standalone HTML export
- [x] Deployment on Amplify with a custom domain
- [x] Rate limiting for the public API
- [ ] Shadow support and PBR material refinement

## License

MIT ([`LICENSE`](LICENSE)).
