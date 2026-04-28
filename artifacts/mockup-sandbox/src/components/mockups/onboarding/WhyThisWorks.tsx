import "./_group.css";

export function WhyThisWorks() {
  return (
    <div className="r122-frame">
      <div className="r122-dots">
        <span className="r122-dot" />
        <span className="r122-dot active" />
        <span className="r122-dot" />
      </div>

      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "16px 0",
        }}
      >
        <div
          style={{
            color: "var(--r122-cream)",
            fontWeight: 600,
            fontSize: 30,
            lineHeight: "36px",
            letterSpacing: "-0.3px",
            marginBottom: 24,
          }}
        >
          Why This Works
        </div>

        <div
          style={{
            color: "var(--r122-cream-muted)",
            fontWeight: 400,
            fontSize: 16,
            lineHeight: "26px",
          }}
        >
          These meditations are powerful affirmations rooted in Scripture. When
          you hear them in your own voice repeatedly, they sink deep into your
          subconscious mind, reshape your thought patterns, and replace fear
          and worry with peace and faith. Consistent daily listening creates
          real transformation.
        </div>
      </div>

      <button type="button" className="r122-cta">
        I&rsquo;m Ready to Renew My Mind
      </button>
    </div>
  );
}
