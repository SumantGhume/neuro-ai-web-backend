# 🧠 NeuroAI MERN API Gateway & Backend

High-throughput governance layer for user authentication, API key management, Redis rate limiting, credit metering, and AI model routing.

---

## 🚀 Quick Start

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment
```bash
cp .env.example .env
```
Ensure your MongoDB Atlas and Redis URLs are configured in `.env`.

### 3. Run Development Server
```bash
npm run dev
```

### 4. Run Test Suite
```bash
npm test
```
Runs the 24-step integration test suite with automated test-fixture isolation.

---

## 🔒 Security & Architecture
- **API Keys:** Kept in MongoDB as salted SHA-256 hashes (`neuro_live_*` / `neuro_test_*`).
- **Rate Limiting:** Enforces sliding-window Redis RPM checks.
- **Quota Metering:** Pre-verifies available tokens before proxying requests to downstream AI microservices.
