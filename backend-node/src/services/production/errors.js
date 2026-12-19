class ProductionError extends Error {
  constructor(code, message, status = 400, details) {
    super(message);
    this.name = 'ProductionError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

module.exports = { ProductionError };
