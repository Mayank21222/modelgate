# Build an LLM Gateway with LiteLLM, Gemini, Next.js and Vercel

Act as a senior full-stack AI infrastructure engineer. Build a polished, working portfolio project called **ModelGate — Multi-Tenant LLM Gateway**.

I want to build a real LLM gateway without implementing every gateway capability from scratch. Use the official open-source LiteLLM project as the underlying gateway engine and build my own management API, dashboard, configuration and observability layer around it.

## 1. First, study these references

Use these as implementation references:

- Official LiteLLM GitHub: https://github.com/BerriAI/litellm
- LiteLLM gateway documentation: https://docs.litellm.ai/docs/
- LiteLLM routing and fallback documentation: https://docs.litellm.ai/docs/routing
- LiteLLM Gemini provider documentation: https://docs.litellm.ai/docs/providers/gemini

Do not copy an entire project blindly. Understand the relevant components and reuse LiteLLM's existing capabilities wherever possible.

Before coding:
1. Inspect the current repository.
2. Propose a simple architecture and folder structure.
3. Identify which features LiteLLM already implements and which custom features we need to implement.
4. Create a phased implementation plan.
5. Avoid unnecessary abstractions and overengineering.

## 2. Technology stack

### Frontend
- Next.js with React and TypeScript.
- Tailwind CSS.
- A clean, modern SaaS dashboard interface.
- Recharts for analytics and usage visualizations.
- Deploy the frontend on Vercel.

### Backend
- Python and FastAPI.
- LiteLLM Proxy as the underlying LLM gateway.
- Redis for shared token-bucket rate limiting and shared state.
- PostgreSQL for application data, teams, configuration and usage records.
- SQLAlchemy and Pydantic where appropriate.

### AI provider
- Google Gemini API through LiteLLM.
- Read the Gemini API key from the environment variable GEMINI_API_KEY.
- Never expose the Gemini API key in frontend code or browser requests.
- Keep model names configurable rather than hardcoding them throughout the application.
- Use a suitable currently available Gemini Flash model as the default, after checking LiteLLM's current Gemini documentation.

### Observability
- OpenTelemetry for traces and instrumentation.
- Prometheus for metrics.
- Grafana for dashboards.

Do not replace these observability requirements with simple console logs.

## 3. Architecture and responsibilities

Build the system using the following architecture:

Next.js dashboard → FastAPI management/API layer → LiteLLM Proxy → Gemini API.

Redis and PostgreSQL provide shared infrastructure.

The Next.js application must not communicate directly with Gemini. All model requests must pass through the gateway.

Use LiteLLM for capabilities it already provides, including:
- OpenAI-compatible gateway API.
- Model/provider routing.
- Retry and fallback mechanisms.
- Virtual keys and key-based usage attribution.
- Budget and rate-limit functionality where supported.
- Provider error normalization.

Build custom application functionality only where necessary, especially the dashboard, team management experience, request analytics, custom policies and demo experience.

Clearly document which functionality comes from LiteLLM and which functionality I implemented.

## 4. Core features

### A. Unified LLM API

Expose an API endpoint that accepts a standard chat-completion request.

Example:

POST /v1/chat/completions

A client should be able to call my gateway without needing to know the underlying provider's API implementation.

Support:
- Model selection using configured model aliases.
- Standard messages.
- Temperature and token limits.
- Streaming responses if supported by the chosen LiteLLM configuration.
- Consistent error responses.
- Request IDs for tracing.

Provide a simple API playground in the dashboard where a recruiter can submit a prompt and see the response, selected model, provider and latency.

### B. Gemini integration

Connect Gemini using LiteLLM's Gemini provider.

Requirements:
- Keep GEMINI_API_KEY on the backend only.
- Configure Gemini models through LiteLLM's configuration.
- Display the selected model and provider for each request.
- Track input tokens, output tokens and estimated cost when usage and pricing data are available.
- Handle quota errors, timeouts, invalid requests and provider failures.

If the API key is unavailable, the project must still start in a clearly labelled demo mode. Demo responses must not be presented as real Gemini responses.

### C. Model routing and fallback

Implement configurable routing and fallback behaviour using LiteLLM wherever possible.

Demonstrate:
- A primary Gemini model.
- A secondary configured Gemini model as a fallback, where supported.
- Retry and timeout handling.
- Provider/model health status.
- Circuit-breaker or cooldown behaviour using supported LiteLLM capabilities.

If all real Gemini deployments use the same provider, clearly explain that this demonstrates model-level fallback, not independent-provider redundancy.

Add a simulated provider-failure test so a recruiter can observe a fallback event without intentionally exhausting a real API quota.

Do not claim a successful real provider failover when only a simulation was executed.

### D. Multi-tenant teams and API keys

Implement a simple multi-tenant management experience.

Features:
- Create and list teams.
- Assign a team a virtual gateway key.
- Associate requests and usage with a team.
- Display team-level usage.
- Configure per-team budgets.
- Configure per-team request/token limits.

Reuse LiteLLM's virtual key and team management features where practical. Do not unnecessarily recreate its authentication and key-management internals.

Store only hashed application credentials where appropriate. Never expose administrative or provider secrets to the browser.

### E. Redis token-bucket rate limiting

Implement or configure a Redis-backed token-bucket rate limiter.

Requirements:
- Per-team limits.
- Token refill over time.
- Rejection when the bucket is exhausted.
- A clear rate-limit response.
- Shared state across backend instances.

Add tests proving that limits work across multiple requests and that Redis is actually used in the deployed configuration.

Do not implement a process-local dictionary and describe it as distributed rate limiting.

### F. Budget management

Support:
- Per-team spending budgets.
- Usage attribution.
- Budget threshold warnings.
- Hard rejection after a configured budget is reached.
- A clear explanation of whether cost is estimated or provider-reported.

Show current spend, remaining budget and budget utilization in the dashboard.

### G. Request logs and analytics

For each request, record:
- Request ID.
- Team.
- Model.
- Provider.
- Input tokens.
- Output tokens.
- Latency.
- Estimated cost.
- Success/failure.
- Error category.
- Routing/fallback outcome.
- Timestamp.

Avoid storing raw prompt and response content by default. Add appropriate redaction and retention controls.

Create dashboard visualizations for:
- Requests over time.
- Token usage over time.
- Latency and percentiles.
- Error rate.
- Spend by team.
- Spend by model.
- Provider/model distribution.
- Fallback events.

### H. Observability

Integrate:
- OpenTelemetry traces.
- Prometheus metrics.
- Grafana dashboards.

Expose metrics covering:
- Request count.
- Request latency.
- Input and output token usage.
- Error count.
- Provider/model.
- Team attribution.
- Cost where available.
- Fallback events.

Include trace IDs in request logs so an individual request can be investigated.

Do not log secrets or raw sensitive prompts.

## 5. Frontend dashboard

Build a polished, recruiter-friendly interface with these pages:

1. **Overview**
   - Total requests.
   - Total tokens.
   - Estimated spend.
   - Average latency.
   - Error rate.
   - Provider/model status.
   - Recent requests.

2. **Playground**
   - Prompt input.
   - Model selection.
   - Temperature and token controls.
   - Submit request.
   - Streaming output if implemented.
   - Latency, token usage and routing details.

3. **Models and Routing**
   - Configured model aliases.
   - Provider information.
   - Primary and fallback configuration.
   - Health/status indicators.

4. **Teams and API Keys**
   - Create and view teams.
   - Create/revoke virtual keys.
   - Configure limits and budgets.
   - Display key prefixes only; never show stored secrets.

5. **Usage and Analytics**
   - Request history.
   - Token usage.
   - Cost breakdown.
   - Latency and error charts.
   - Team/model filters.

6. **Gateway Logs**
   - Request ID.
   - Status.
   - Model.
   - Team.
   - Latency.
   - Error details.
   - Fallback outcome.

7. **Settings**
   - Gateway configuration.
   - Demo/live mode indicator.
   - Provider connection status.

The design should feel like a real developer infrastructure product, not a generic chatbot template.

## 6. Public deployment

I specifically want a publicly accessible application that recruiters can open and use.

### Frontend
Deploy the Next.js application to Vercel.

### Backend
Deploy FastAPI and LiteLLM as backend services on a platform that supports persistent services and the required runtime.

Use managed Redis and PostgreSQL services where needed.

Do not assume that deploying Next.js to Vercel also deploys the Python gateway, Redis or Grafana.

Configure:
- NEXT_PUBLIC_API_URL for the public frontend API base URL.
- GEMINI_API_KEY for the backend.
- Database connection string.
- Redis connection string.
- LiteLLM administrative credentials.
- Any required observability configuration.

Keep all secrets in the relevant hosting platform's environment-variable settings.

Check current platform limitations, free-tier availability and deployment requirements before choosing providers. Prefer low-cost options, but do not promise that every component can run permanently for free.

If a deployment requires my account login, payment method, API key or manual approval, stop at that point and give me the exact steps needed. Never pretend deployment succeeded.

### Public recruiter demo

Provide a usable demo experience:
- A recruiter can open the frontend without setting up the project locally.
- A demo team and restricted demo key are available.
- The playground can be tested with a safe request allowance.
- Demo mode is clearly identified if real Gemini credentials are not configured.
- The interface must not expose administrative credentials or the Gemini key.
- Prevent public users from changing global gateway configuration or creating unlimited keys.

If authentication is needed for administrative features, keep the public demo experience simple and protect the management functions.

## 7. Tests and proof

Create automated tests for:
- Successful Gemini request.
- Missing Gemini API key.
- Invalid model.
- Provider timeout.
- Fallback behaviour.
- Rate-limit rejection.
- Budget exhaustion.
- Team usage attribution.
- Request logging.
- Metrics generation.
- Unauthorized management requests.

Separate mocked tests from real-provider integration tests.

Include a script that can demonstrate:
1. A normal request.
2. A simulated primary-model failure and fallback.
3. A rate-limit rejection.
4. A budget rejection.
5. The resulting usage and metrics.

Do not fabricate test results, cost savings, latency improvements or provider availability.

## 8. Documentation and portfolio presentation

Write a strong README containing:
- Problem statement.
- Architecture diagram.
- Why an LLM gateway is useful.
- Why LiteLLM was reused.
- What I implemented myself.
- Gemini integration.
- Routing and fallback design.
- Redis token-bucket design.
- Budget and team isolation.
- Observability.
- Local setup.
- Deployment instructions.
- Live demo URL.
- API documentation URL.
- Real test results.
- Cost and latency methodology.
- Limitations and future improvements.

Include screenshots and a short demo walkthrough.

Make the project easy to understand in five minutes.

## 9. Development rules

- Work in small, testable phases.
- Inspect the repository before changing files.
- Do not overwrite existing working code unnecessarily.
- Keep the code beginner-friendly and well structured.
- Avoid implementing features already provided by LiteLLM without a strong reason.
- Pin compatible dependency versions.
- Provide .env.example with placeholders only.
- Never commit secrets.
- Add a Docker Compose setup for local development.
- Keep local and deployed configuration separate.
- Make sure the application works without requiring my MacBook to remain running.
- Do not use Streamlit.
- Do not use a local Ollama server as the production inference backend.
- Do not claim production readiness simply because a demo works.

## 10. Implementation order

Build in this order and verify each stage before proceeding:

Phase 1: Repository inspection, architecture and LiteLLM proof of concept.

Phase 2: Gemini connection and unified gateway API.

Phase 3: FastAPI management layer, PostgreSQL and Redis.

Phase 4: Teams, virtual keys, rate limits and budgets.

Phase 5: Fallback handling, request logging and observability.

Phase 6: Next.js dashboard and playground.

Phase 7: Automated tests and demo mode.

Phase 8: Public backend deployment and Vercel frontend deployment.

Phase 9: End-to-end testing using the actual public URLs.

At the end of every phase, summarize:
- Files created or modified.
- What works.
- Tests executed and their actual results.
- Known limitations.
- Exact next steps.

**Final objective:** Deliver a working public LLM Gateway portfolio application with a Next.js dashboard on Vercel, a separately hosted FastAPI/LiteLLM backend, Gemini integration, Redis-backed rate limiting, team budgets, fallback routing and observability. Reuse LiteLLM intelligently rather than rebuilding a mature gateway engine from scratch.
