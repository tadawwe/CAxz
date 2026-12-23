# DerivEdge / DerivAlchemist

Next.js 15 trading intelligence dashboard integrated with Deriv and Firebase, configured for **GitHub Pages** deployment.

## Deploying to GitHub Pages

1. **Push to GitHub**: Commit and push this repository to your `main` branch on GitHub.
2. **Enable GitHub Pages**:
   - Open your repository on GitHub and go to **Settings -> Pages**.
   - Under **Build and deployment -> Source**, select **GitHub Actions**.
3. **Automatic Build & Deploy**:
   - Pushing to `main` triggers `.github/workflows/static.yml`, which builds the static Next.js export into `./out` using your repository name as the base path (e.g., `/CAxz`) and publishes it to GitHub Pages automatically.
   - You can also re-run it manually anytime from the **Actions** tab.
4. **Sign In**:
   - Use **PAT Login** or **API Token** directly in the app. All Deriv account discovery, WebSocket OTP handshakes, live ticks, and trade execution run directly between your browser and Deriv's servers.
5. **Firebase Authentication** *(if used)*:
   - Add your GitHub Pages domain (e.g., `tadawwe.github.io`) to **Firebase Console -> Authentication -> Settings -> Authorized domains**.
