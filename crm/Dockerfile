FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY crm/server.js crm/index.html ./

EXPOSE 3000
CMD ["node", "server.js"]
