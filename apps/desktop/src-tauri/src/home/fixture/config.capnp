# The runtime the agent supervises until the home's own bundle ships inside Sylo.app: the same services, socket and command line as the
# configuration apps/home generates (the agent passes the folders, the bridge's socket and the loopback address), running a Worker that
# answers its health check and says whether the agent's bridge answers it. It holds no path, port or secret.
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "home", worker = .home),
    # The objects' and the blobs' folders, which the agent names with --directory-path.
    (name = "do", disk = (writable = true)),
    (name = "blobs", disk = (writable = true)),
    # The agent's bridge, which it names with --external-addr.
    (name = "keeper", external = (http = ())),
    # Every other request goes to public addresses only.
    (name = "internet", network = (allow = ["public"], tlsOptions = (trustBrowserCas = true))),
  ],
  # One socket, on the loopback address the agent names with --socket-addr.
  sockets = [(name = "http", http = (), service = "home")],
);

const home :Workerd.Worker = (
  modules = [(name = "worker.js", esModule = embed "worker.js")],
  compatibilityDate = "2026-08-15",
  globalOutbound = "internet",
  bindings = [
    (name = "HOME_BLOBS", service = "blobs"),
    (name = "HOME_KEEPER", service = "keeper"),
  ],
);
