# shAIder API image for Google Cloud Run (server/). The site itself is static
# and deployed to GitHub Pages; this image holds only the API.
FROM node:22-slim
WORKDIR /app
COPY server/package.json server/package-lock.json server/
RUN cd server && npm ci --omit=dev --no-fund --no-audit
COPY api/shader-core.js api/
COPY server/*.js server/
ENV NODE_ENV=production
USER node
CMD ["node", "server/index.js"]
