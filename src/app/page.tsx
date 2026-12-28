// Placeholder shell. The real experience (vinyl loader, p5 canvas, message field, editor,
// posting) is owned by M2+M3; this page exists so `npm run build` has a route to compile.
export default function Page() {
  return (
    <main style={{ maxWidth: 'min(720px, 100% - 32px)', margin: '0 auto', padding: '64px 0' }}>
      <h1 style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontWeight: 400, fontSize: 40, letterSpacing: '-.035em' }}>
        Moment
      </h1>
      <p style={{ color: '#625850' }}>
        Scaffold placeholder. The generative engine lives in <code>src/engine/</code> and the page arrives in the next milestone.
      </p>
    </main>
  );
}
