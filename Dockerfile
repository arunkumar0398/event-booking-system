FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --ignore-scripts
COPY src ./src
COPY schema.sql openapi.json EventBooking.postman_collection.json ./
USER node
EXPOSE 3000
CMD ["npm","start"]
