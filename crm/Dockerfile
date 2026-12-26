FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY server.js index.html ./

EXPOSE 3000
CMD ["node", "server.js"]
