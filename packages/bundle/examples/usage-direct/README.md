# Usage (direct)

Shows your Claude and ChatGPT 5-hour and 7-day use and when each resets, with no computer of yours on. A function in `server/index.js` runs every 30 minutes while Sylo is open
(and while your phone is closed, once you sign the card Sylo sends), refreshes each sign-in and reads the usage. The sign-ins are typed once into Keys and sign-ins and are never
shown to the app's code, to Sylo or in any log.
