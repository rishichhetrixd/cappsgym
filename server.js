"use strict";

require("dotenv").config();

const http = require("node:http");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const nodemailer = require("nodemailer");

const port = Number(process.env.PORT || 3000);
const gmailUser = process.env.GMAIL_USER;
const gmailAppPassword = (process.env.GMAIL_APP_PASSWORD || "").replace(/\s+/g, "");
const allowedInterests = new Set(["Show me around", "Open Gym", "All Access", "1:1 Coaching"]);
const requestCounts = new Map();
const rateLimitWindowMs = 60 * 60 * 1000;
const maxRequestsPerWindow = 3;

if (!gmailUser || !gmailAppPassword) {
  console.error("Set GMAIL_USER and GMAIL_APP_PASSWORD in your .env file before starting the server.");
  process.exit(1);
}

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("PORT must be a whole number between 1 and 65535.");
  process.exit(1);
}

const transporter = nodemailer.createTransport({
  host: "smtp.gmail.com",
  port: 465,
  secure: true,
  auth: {
    user: gmailUser,
    pass: gmailAppPassword
  }
});

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body)
  });
  response.end(body);
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > 8192) {
      const error = new Error("Request body is too large.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const error = new Error("Invalid request data.");
    error.statusCode = 400;
    throw error;
  }
}

function isSameOriginRequest(request) {
  const origin = request.headers.origin;
  if (!origin || !request.headers.host) return false;

  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

function isRateLimited(ipAddress) {
  const now = Date.now();
  const recentRequests = (requestCounts.get(ipAddress) || [])
    .filter((timestamp) => now - timestamp < rateLimitWindowMs);

  if (recentRequests.length >= maxRequestsPerWindow) {
    requestCounts.set(ipAddress, recentRequests);
    return true;
  }

  recentRequests.push(now);
  requestCounts.set(ipAddress, recentRequests);
  return false;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

async function handleTrialRequest(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  if (!isSameOriginRequest(request)) {
    sendJson(response, 403, { error: "This request could not be verified. Please reload the page and try again." });
    return;
  }

  const ipAddress = request.socket.remoteAddress || "unknown";
  if (isRateLimited(ipAddress)) {
    sendJson(response, 429, { error: "Too many requests. Please try again later." });
    return;
  }

  let data;
  try {
    data = await readJsonBody(request);
  } catch (error) {
    sendJson(response, error.statusCode || 400, { error: error.message });
    return;
  }

  const name = typeof data.name === "string" ? data.name.trim() : "";
  const email = typeof data.email === "string" ? data.email.trim() : "";
  const interest = typeof data.interest === "string" ? data.interest : "";
  const website = typeof data.website === "string" ? data.website.trim() : "";

  if (website) {
    sendJson(response, 400, { error: "This request could not be accepted." });
    return;
  }
  if (!name || name.length > 80) {
    sendJson(response, 400, { error: "Enter a name of 1 to 80 characters." });
    return;
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    sendJson(response, 400, { error: "Enter a valid email address." });
    return;
  }
  if (!allowedInterests.has(interest)) {
    sendJson(response, 400, { error: "Choose a valid trial interest." });
    return;
  }

  const escapedName = escapeHtml(name);
  const escapedInterest = escapeHtml(interest);

  try {
    await transporter.sendMail({
      from: `"Royal Fitness" <${gmailUser}>`,
      to: email,
      replyTo: gmailUser,
      subject: "Your Royal Fitness free-week request",
      text: [
        `Hi ${name},`,
        "",
        "Thanks for requesting a free week at Royal Fitness.",
        `Your selected interest: ${interest}`,
        "",
        "If you have any questions, reply to this email and our team will be glad to help.",
        "",
        "Royal Fitness"
      ].join("\n"),
      html: `<div style="background:#111310;padding:32px;font-family:Arial,sans-serif;color:#f3f2ec"><div style="max-width:560px;margin:0 auto;padding:32px;background:#191b17;border:1px solid #34372d"><p style="color:#c6f36a;font-size:12px;font-weight:bold;letter-spacing:2px;text-transform:uppercase">Royal Fitness</p><h1 style="font-size:28px;line-height:1.2">Your first week starts here.</h1><p style="color:#c4c6bd">Hi ${escapedName}, thanks for requesting a free week with us. We’ve received your interest in <strong style="color:#c6f36a">${escapedInterest}</strong>.</p><p style="color:#c4c6bd">If you have any questions, reply to this email and our team will be glad to help.</p></div></div>`
    });
  } catch (error) {
    console.error("Failed to send trial confirmation:", error.message);
    sendJson(response, 502, { error: "We couldn't send your confirmation right now. Please try again shortly." });
    return;
  }

  sendJson(response, 200, { message: "Confirmation email sent." });
}

async function handleRequest(request, response) {
  let pathname;
  try {
    pathname = new URL(request.url || "/", "http://localhost").pathname;
  } catch {
    sendJson(response, 400, { error: "Invalid request path." });
    return;
  }

  if (pathname === "/api/trial") {
    await handleTrialRequest(request, response);
    return;
  }

  if (request.method !== "GET") {
    response.writeHead(405, { Allow: "GET", "Content-Type": "text/plain; charset=utf-8" });
    response.end("Method Not Allowed");
    return;
  }

  const pages = {
    "/": "index.html",
    "/index.html": "index.html",
    "/under-development.html": "under-development.html"
  };
  const pageName = pages[pathname];

  if (!pageName) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not Found");
    return;
  }

  try {
    const page = await readFile(path.join(__dirname, pageName));
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": page.length
    });
    response.end(page);
  } catch (error) {
    console.error(`Failed to read ${pageName}:`, error.message);
    response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Unable to load the page.");
  }
}

async function start() {
  await transporter.verify();

  const server = http.createServer((request, response) => {
    handleRequest(request, response).catch((error) => {
      console.error("Request failed:", error.message);
      if (!response.headersSent) {
        sendJson(response, 500, { error: "Something went wrong. Please try again." });
      } else {
        response.destroy();
      }
    });
  });

  server.listen(port, "0.0.0.0", () => {
    console.log(`Royal Fitness site listening on port ${port}`);
  });
}

start().catch((error) => {
  console.error("Unable to start the email server:", error.message);
  process.exitCode = 1;
});
