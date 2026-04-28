import "./_group.css";

const bullets = [
  "Play individual meditations",
  "Loop all meditations",
  "Create and play custom playlists",
];

export function DailyPractice() {
  return (
    <div className="r122-frame">
      <div className="r122-dots" style={{ marginBottom: 24 }}>
        <span className="r122-dot" />
        <span className="r122-dot" />
        <span className="r122-dot active" />
      </div>

      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          padding: "8px 0",
        }}
      >
        <div
          style={{
            color: "var(--r122-gold)",
            fontWeight: 600,
            fontSize: 13,
            lineHeight: "18px",
            letterSpacing: 1.4,
            textTransform: "uppercase",
            marginBottom: 8,
          }}
        >
          Just 10 minutes a day
        </div>
        <div
          style={{
            color: "var(--r122-cream)",
            fontWeight: 600,
            fontSize: 30,
            lineHeight: "36px",
            letterSpacing: "-0.3px",
            marginBottom: 20,
          }}
        >
          Your Daily Practice
        </div>

        <div
          style={{
            color: "var(--r122-cream-muted)",
            fontWeight: 400,
            fontSize: 15,
            lineHeight: "24px",
            marginBottom: 18,
          }}
        >
          Listen every day for the best results.
        </div>

        <div
          style={{
            color: "var(--r122-cream-muted)",
            fontWeight: 400,
            fontSize: 15,
            lineHeight: "24px",
            marginBottom: 8,
          }}
        >
          You can:
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 8,
            marginBottom: 18,
          }}
        >
          {bullets.map((b) => (
            <div
              key={b}
              style={{ display: "flex", alignItems: "flex-start", gap: 12 }}
            >
              <span
                style={{
                  width: 5,
                  height: 5,
                  borderRadius: 3,
                  background: "var(--r122-gold)",
                  marginTop: 9,
                  flexShrink: 0,
                }}
              />
              <span
                style={{
                  flex: 1,
                  color: "var(--r122-cream-muted)",
                  fontWeight: 400,
                  fontSize: 15,
                  lineHeight: "22px",
                }}
              >
                {b}
              </span>
            </div>
          ))}
        </div>

        <div
          style={{
            color: "var(--r122-cream-muted)",
            fontWeight: 400,
            fontSize: 15,
            lineHeight: "24px",
            marginBottom: 18,
          }}
        >
          Many people like to listen for about 10 minutes at a time, especially
          in the morning or before bed. Keep them playing in the background
          while working or falling asleep.
        </div>

        <div
          style={{
            color: "var(--r122-cream-muted)",
            fontWeight: 400,
            fontSize: 15,
            lineHeight: "24px",
          }}
        >
          The more you hear God&rsquo;s truth spoken in your own voice, the
          more it becomes your natural way of thinking.
        </div>
      </div>

      <button type="button" className="r122-cta">
        Continue to Voice Setup
      </button>
    </div>
  );
}
