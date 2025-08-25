import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { initializeSocket } from "./socket.js";
import http from "http";

import authRoutes from "./routes/auth.js";
import creditsRoutes from "./routes/credits.js";
import aiRoutes from "./routes/ai.js";
import characterRoutes from "./routes/character.js";

dotenv.config();
const app = express();
const PORT = process.env.PORT || 4000;
const server = http.createServer(app);
initializeSocket(server);

app.use(cors());
app.use(express.json());

app.use("/auth", authRoutes);
app.use("/credits", creditsRoutes);
app.use("/chat", aiRoutes);
app.use("/image", aiRoutes);
app.use("/character", characterRoutes);

server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
