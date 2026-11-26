import mongoose from 'mongoose';

const creditTransactionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      index: true
    },
    adminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    amount: {
      type: Number,
      required: true // Fiat amount in Currency (e.g. ₹5000)
    },
    creditsAdded: {
      type: Number,
      required: true // Credits credited to client
    },
    previousQuota: {
      type: Number,
      required: true
    },
    newQuota: {
      type: Number,
      required: true
    },
    paymentMode: {
      type: String,
      enum: ['cash', 'bank_transfer', 'cheque', 'upi', 'promo_grant', 'other'],
      default: 'cash'
    },
    note: {
      type: String,
      trim: true,
      default: 'Manual Payment Record'
    },
    referenceNumber: {
      type: String,
      trim: true,
      default: ''
    }
  },
  {
    timestamps: true
  }
);

// Keep userId and vendorId synchronized
creditTransactionSchema.pre('validate', function () {
  if (!this.userId && this.vendorId) this.userId = this.vendorId;
  if (!this.vendorId && this.userId) this.vendorId = this.userId;
});

creditTransactionSchema.index({ userId: 1, createdAt: -1 });
creditTransactionSchema.index({ vendorId: 1, createdAt: -1 });

export const CreditTransaction = mongoose.models.CreditTransaction || mongoose.model('CreditTransaction', creditTransactionSchema);
export default CreditTransaction;
