import "./_group.css";

export function Welcome() {
  return (
    <div className="r122-frame">
      <div className="r122-dots">
        <span className="r122-dot active" />
        <span className="r122-dot" />
        <span className="r122-dot" />
      </div>

      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "24px 0",
        }}
      >
        <div
          style={{
            color: "var(--r122-gold)",
            fontWeight: 600,
            fontSize: 11,
            letterSpacing: 2,
            textTransform: "uppercase",
            marginBottom: 16,
            textAlign: "center",
          }}
        >
          ROMANS 12:2
        </div>

        <div
          style={{
            color: "var(--r122-cream)",
            fontWeight: 600,
            fontSize: 32,
            lineHeight: "38px",
            letterSpacing: "-0.4px",
            textAlign: "center",
            marginBottom: 28,
          }}
        >
          Welcome to Romans 12:2
        </div>

        <div
          style={{
            padding: "18px 16px",
            marginBottom: 28,
            borderTop: "1px solid var(--r122-rule)",
            borderBottom: "1px solid var(--r122-rule)",
          }}
        >
          <div
            style={{
              color: "var(--r122-cream)",
              fontWeight: 400,
              fontStyle: "italic",
              fontSize: 17,
              lineHeight: "26px",
              textAlign: "center",
              marginBottom: 8,
            }}
          >
            &ldquo;Be transformed by the renewing of your mind.&rdquo;
          </div>
          <div
            style={{
              color: "var(--r122-gold)",
              fontWeight: 500,
              fontSize: 12,
              letterSpacing: 1.4,
              textTransform: "uppercase",
              textAlign: "center",
            }}
          >
            Romans 12:2
          </div>
        </div>

        <div
          style={{
            color: "var(--r122-cream-muted)",
            fontWeight: 400,
            fontSize: 16,
            lineHeight: "24px",
            textAlign: "center",
          }}
        >
          You&rsquo;re not just listening to meditations. You&rsquo;re rewiring
          your thoughts with God&rsquo;s truth.
        </div>
      </div>

      <button type="button" className="r122-cta">
        Let&rsquo;s Begin
      </button>
    </div>
  );
}
