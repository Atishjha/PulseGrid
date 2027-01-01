FROM node:24-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY engine.js server.js auth.js transport.js provisioning.js index.html login.html ./
USER node
ENV DATA_DIR=/tmp
CMD ["node","server.js"]
