FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --ignore-scripts --package-lock=false && npm cache clean --force
COPY src ./src
COPY public ./public
RUN mkdir data && chown -R node:node /app
USER node
ENV NODE_ENV=production DATABASE_PATH=/app/data/storeclone.sqlite
EXPOSE 3000
CMD ["node","src/server.mjs"]
