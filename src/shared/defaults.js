// Shared defaults. Classic script (works via <script>, content_scripts, or `import` from a module).
(function () {
  const DEFAULT_SETTINGS = {
    provider: "claude-code", // "anthropic" | "claude-code" | "openai" | "openai-compatible"
    apiKey: "",
    model: "",
    fastModel: "", // cheaper model for form answers and cover letters; "" = DEFAULT_FAST_MODELS
    baseUrl: "", // for openai-compatible (Ollama: http://localhost:11434/v1, LM Studio, OpenRouter...)
    tailorResume: false, // opt-in: tailoring every application is the biggest token cost
    uploadCoverLetter: true,
    answerWithAI: true,
    overwriteFilled: false,
    showFloatingButton: true,
    resumeFormat: "pdf",
  };

  const DEFAULT_MODELS = {
    anthropic: "claude-sonnet-5-5",
    "claude-code": "sonnet",
    openai: "gpt-4.1-mini",
    "openai-compatible": "llama3.1",
  };

  // Used for form answers and cover letters. openai-compatible has no default: it uses the main model.
  const DEFAULT_FAST_MODELS = {
    anthropic: "claude-haiku-5-5",
    "claude-code": "haiku",
    openai: "gpt-4.1-mini",
  };

  // Answers to common screening questions that can't be read off a resume.
  const DEFAULT_PREFERENCES = {
    workAuthorization: "",
    requiresSponsorship: "",
    willingToRelocate: "",
    remotePreference: "",
    desiredSalary: "",
    noticePeriod: "",
    earliestStartDate: "",
    yearsExperience: "",
    howDidYouHear: "LinkedIn",
    pronouns: "",
    highestEducation: "",
    gender: "Decline to self-identify",
    identifiesAsTransgender: "Decline to self-identify",
    sexualOrientation: "Decline to self-identify",
    raceEthnicity: "Decline to self-identify",
    hispanicLatino: "Decline to self-identify",
    veteranStatus: "I don't wish to answer",
    disabilityStatus: "I don't wish to answer",
    additionalInfo: "",
  };

  const EMPTY_PROFILE = {
    name: "",
    firstName: "",
    lastName: "",
    email: "",
    phone: "",
    headline: "",
    location: { address: "", city: "", state: "", zip: "", country: "" },
    links: { linkedin: "", github: "", portfolio: "", other: [] },
    summary: "",
    skills: [],
    experience: [],
    education: [],
    projects: [],
    certifications: [],
  };

  const DEFAULT_BASE_URLS = {
    "claude-code": "http://127.0.0.1:8787/v1",
    "openai-compatible": "http://localhost:11434/v1",
  };

  globalThis.AIApplyDefaults = { DEFAULT_SETTINGS, DEFAULT_MODELS, DEFAULT_FAST_MODELS, DEFAULT_BASE_URLS, DEFAULT_PREFERENCES, EMPTY_PROFILE };
})();
