---
layout: home

hero:
  name: Songbird
  text: Self-hosted chat
  tagline: A secure, lightweight chat platform designed to empower digital freedom worldwide.
  image:
    src: /songbird-hero.svg
    alt: Songbird
  actions:
    - theme: brand
      text: Get Started
      link: /Deployment-Script
    - theme: alt
      text: View on GitHub
      link: https://github.com/bllackbull/Songbird

features:
  - icon: 🚀
    title: Easy Install
    details: One-line deployment script handles dependencies, build, Nginx, and SSL for you.
    link: /Deployment-Script
  - icon: 🐳
    title: Docker Ready
    details: Official ready-to-use Docker images and Docker Compose setup for fast, scalable deployment anywhere.
    link: /Installation-Docker
  - icon: 🛡️
    title: Admin Panel
    details: Comprehensive management interface for users, chats, settings, and system operations.
    link: /Admin-Panel
  - icon: 🔧
    title: Configurable
    details: Tune ports, uploads, retention, push, and more through environment variables or admin UI.
    link: /Environment-Variables
  - icon: ☁️
    title: Object Storage & Media Worker
    details: Pluggable S3-compatible cloud storage, standalone HTTP push media transcoding worker, and CDN support.
    link: /Object-Storage
  - icon: 📡
    title: Remote Channels
    details: Mirror Telegram channels or other Songbird channels into your own channels.
    link: /Remote-Channel-Setup
  - icon: 👍
    title: Message Reactions
    details: Right-click or long-press a message to choose an emoji. Tap a reaction to switch to it or tap your own to remove it. Each account gets one reaction per message. Secret chats exclude reactions.
  - icon: 📋
    title: Copy and Paste Media
    details: Paste images or video files into the chat input with Cmd+V or Ctrl+V, or choose Attach file > Paste media. Review the preview before sending. Right-click or long-press a photo or video and choose “Copy image” or “Copy video”. Copying requires browser clipboard support on HTTPS or localhost. Videos also require custom clipboard formats.
  - icon: 📞
    title: Voice & Video Calls
    details: Real-time peer-to-peer voice and video calling powered by WebRTC with low-latency signaling.
    link: /Voice-Video-Calls
  - icon: 🔐
    title: Secret Chats
    details: Optional 1-on-1 end-to-end encrypted chats using browser Web Crypto with epoch re-keying and key verification.
    link: /Secret-Chats
  - icon: 🩺
    title: Troubleshooting
    details: Diagnose DNS, network, push, and deployment issues with practical guides.
    link: /Troubleshooting
---
