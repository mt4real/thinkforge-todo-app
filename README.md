# ThinkForge Todo App

A full-stack Todo web application built with **FastAPI**, **SQLAlchemy**, **Supabase PostgreSQL**, and **React + Vite** for **Team ThinkForge** at the **ATF AI Challenge**.

## Features

- **Authentication & Token Revocation:** Sign up, log in, and log out with hashed passwords (`pwdlib`), short-lived JWT access tokens (`PyJWT`), and token revocation (`jti` tracking).
- **Lists & Tasks Management:** Create, rename, and delete todo lists (`name` up to 120 characters), and create, update, toggle completion, reorder, and delete tasks (`title` up to 255 characters).
- **Ownership & Input Hardening:** Enforces per-user ownership on lists and items, rejects null bytes and non-positive IDs (`gt=0`), and returns generic `401` and `500` responses without leaking internal details.
- **Sanitized Logging:** Redacts sensitive fields (`password`, `authorization`, `token`, `email`, and more) and scrubs inline Bearer tokens, JWTs, and database credentials before writing logs.
- **Supabase Connection Pooling:** Uses SQLAlchemy with `NullPool` and enforced SSL (`sslmode=require`) for remote connections.

## Project Structure

```text
.
├── .env              # Local secrets (git-ignored, never commit)
├── .env.example      # Safe template of required environment variables
├── .gitignore        # Files and folders ignored by Git
├── README.md         # Project guide and setup notes
├── vercel.json       # Vercel deployment and routing configuration
├── backend/          # FastAPI, SQLAlchemy, auth, todos, db, and security modules
└── frontend/         # React + Vite frontend (adjust folder name if placed at root)