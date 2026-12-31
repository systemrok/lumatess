# Validate the public application before copying it to the runtime image.
FROM python:3.13-alpine AS policy
WORKDIR /input
COPY package.json /out/package.json
COPY deploy/stage-hosted.py ./deploy/stage-hosted.py
COPY tools/distribution_policy.py ./tools/distribution_policy.py
COPY app/src/ ./app/src/
COPY app/public/ ./app/public/
RUN python -B deploy/stage-hosted.py /input /out

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=5177 LUMATESS_HOST=0.0.0.0 TITTLE_DATA_DIR=/app/data
COPY LICENSE README.md ./
COPY --from=policy /out/package.json ./package.json
COPY --from=policy /out/app/src/ ./app/src/
COPY --from=policy /out/app/public/ ./app/public/
COPY app/resources/weather/ ./app/resources/weather/
COPY app/resources/factory-pack/ ./app/resources/factory-pack/
COPY app/resources/mode-pack/ ./app/resources/mode-pack/
COPY app/resources/originals/ ./app/resources/originals/
COPY app/resources/studio-build/ ./app/resources/studio-build/
RUN mkdir -p /app/data && chown node:node /app/data
USER node
# Optional public source revision for Logs; never supply secrets or a host identifier.
ARG LUMATESS_IMAGE_REVISION
ENV LUMATESS_IMAGE_REVISION=${LUMATESS_IMAGE_REVISION}
EXPOSE 5177
CMD ["node", "app/src/server.js"]
