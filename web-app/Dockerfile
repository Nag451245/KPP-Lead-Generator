FROM node:24-bookworm-slim
ENV NODE_ENV=production TZ=Asia/Kolkata
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npx playwright-core install --with-deps chromium
COPY . .
CMD ["node", "server.js"]
