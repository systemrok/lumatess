FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=5177 LUMATESS_HOST=0.0.0.0 TITTLE_DATA_DIR=/app/data
COPY package.json LICENSE README.md ./
COPY app/src/ ./app/src/
COPY app/public/ ./app/public/
COPY app/resources/weather/ ./app/resources/weather/
COPY app/resources/factory-pack/ ./app/resources/factory-pack/
COPY app/resources/mode-pack/ ./app/resources/mode-pack/
COPY app/resources/originals/ ./app/resources/originals/
COPY app/resources/studio-build/ ./app/resources/studio-build/
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 5177
CMD ["node", "app/src/server.js"]
