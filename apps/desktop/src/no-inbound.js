/**
 * no-inbound.js — web pages never make the program listen for incoming connections.
 *
 * A page that opens a peer connection (WebRTC) made Chromium announce a made-up local name on
 * the network, which needs a listening port (UDP 5353): Windows Firewall then asked the user
 * whether HydraOps may accept incoming connections, out of nowhere. Without that announcement
 * no port is opened. The name existed to keep the computer's address inside the network from
 * the page, so every page is also limited to the public route: it learns the address any site
 * already sees, and nothing about the local network.
 *
 * Call it before the app is ready: the switch is read when Chromium starts.
 */
function apply(app) {
  app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");
  app.on("web-contents-created", (_event, contents) => {
    try { contents.setWebRTCIPHandlingPolicy("default_public_interface_only"); } catch { /* a kind of contents without it */ }
  });
}

module.exports = { apply };
