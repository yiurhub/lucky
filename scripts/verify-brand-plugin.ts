/** Verify that the lucky-brand client plugin appears in the dsh boot manifest
 *  and that its client.js bundle is served correctly. */
import { startDshHost, stopDshHost, getDshContext } from "@/dsh/host.js";
import { initCoreServices } from "@/services/bootstrap/bootstrap.js";

async function main() {
  await initCoreServices();
  const { port } = await startDshHost();
  console.log(`dsh host ready on port ${port}`);

  // Fetch the index page to find window.__DSH_BOOT__
  const res = await fetch(`http://127.0.0.1:${port}/`);
  const html = await res.text();
  console.log("index status:", res.status, "length:", html.length);

  // Extract __DSH_BOOT__
  const match = html.match(/window\.__DSH_BOOT__\s*=\s*(\{[\s\S]*?\});/);
  if (match) {
    const boot = JSON.parse(match[1]);
    console.log("boot entries count:", boot.entries?.length ?? 0);
    const brandEntry = boot.entries?.find((e: any) => e.id === "@lucky/dsh-client-brand");
    if (brandEntry) {
      console.log("✅ lucky-brand entry found:", JSON.stringify(brandEntry, null, 2));
      // Try fetching the client.js
      const clientUrl = `http://127.0.0.1:${port}${brandEntry.url}`;
      const clientRes = await fetch(clientUrl);
      console.log("client.js status:", clientRes.status, "length:", (await clientRes.text()).length);
    } else {
      console.log("❌ lucky-brand entry NOT found in boot manifest");
      console.log("All entry ids:", boot.entries?.map((e: any) => e.id));
    }
  } else {
    console.log("❌ Could not find __DSH_BOOT__ in index HTML");
    console.log("HTML snippet:", html.slice(0, 500));
  }

  await stopDshHost();
  console.log("Done.");
  process.exit(0);
}

main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
