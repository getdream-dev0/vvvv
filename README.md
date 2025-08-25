# AI Chat Backend

## Tech Stack

- Express.js
- Supabase (PostgreSQL)
- JWT for Auth
- Stripe & AI APIs (planned)

## Setup Instructions

```bash
git clone <repo-url> #clone your project
cd Honey-Ai-Backend

npm install
cp .env.example
# fill out env vars
PORT=
SUPABASE_URL=
SUPABASE_KEY=
JWT_SECRET=
TEST_EMAIL=
TEST_PASSWORD=
OPENAI_API_KEY=


npm run dev
#access it on the localhost::port you have mentioned in PORT(env variable)

# To test all endpoints
# add env variable
TEST_EMAIL=your_test_user_email
TEST_PASSWORD=your_test_user_password
npm run test

```

## Authentication Flow

1. **User Registration**

- Endpoint: `POST /auth/register`
- The user provides an email and password.
- Supabase Auth creates the user and returns a confirmation.

2. **User Login**

- Endpoint: `POST /auth/login`
- The user submits their email and password.
- Supabase Auth verifies credentials and returns an access token and refresh token.

3. **Protected Routes**

- The client includes the access token in the `Authorization` header as `Bearer <token>`.
- The backend uses JWT verification ([`authenticate`](middleware/authMiddleware.js)) to validate the token and extract user info for each request.

4. **Session Management**

- Access tokens are required for all endpoints that modify or access user-specific data (e.g., credits, chat, character creation).
- If the token is missing or invalid, the request is rejected with a 403 error.

5. **Token Verification**

- JWT tokens are signed and verified using the secret in `JWT_SECRET` ([`verifyToken`](src/utils/jwt.js)).
- On each request, the middleware checks the token and attaches the user info to `req.user`.
