import app from "../app.js";

const port = Number(process.env.PORT ?? 8787);
app.listen(port, "0.0.0.0", () => {
  console.log(`TTS TOP 10 GT 2026 nasłuchuje na http://127.0.0.1:${port}`);
});
