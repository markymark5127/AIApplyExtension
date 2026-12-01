// Shared defaults. Classic script (works via <script>, content_scripts, or `import` from a module).
(function () {
  const DEFAULT_SETTINGS = {
    provider: "anthropic", // "anthropic" | "openai" | "openai-compatible"
    apiKey: "",
    model: "",
    baseUrl: "", // for openai-compatible (Ollama: http://localhost:11434/v1, LM Studio, OpenRouter...)
    tailorResume: true,
    uploadCoverLetter: true,
    answerWithAI: true,
    overwriteFilled: false,
    showFloatingButton: true,
    resumeFormat: "pdf",
  };

  const DEFAULT_MODELS = {
    anthropic: "claude-sonnet-5-5",
    openai: "gpt-4.1-mini",
    "openai-compatible": "llama3.1",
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
    gender: "Decline to self-identify",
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

  globalThis.AIApplyDefaults = { DEFAULT_SETTINGS, DEFAULT_MODELS, DEFAULT_PREFERENCES, EMPTY_PROFILE };
})();
