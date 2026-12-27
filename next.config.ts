import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  // The tests build elsewhere: .next belongs to the always-on server.
  distDir: process.env.HTML_EDITOR_DIST_DIR || ".next",
};

export default config;
