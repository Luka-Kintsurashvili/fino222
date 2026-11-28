// Real Solana devnet purchases — genuine on-chain transactions with zero real-money risk,
// matching the hackathon's own "test money, on-chain, tell us why" framing.
//
// No private keys are ever stored for users: each user's devnet wallet is derived
// deterministically from (a server-side pepper + their user id) via SHA-256, so the same
// user always gets the same address, and nobody's key sits in a database row.

import { Connection, Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction, sendAndConfirmTransaction, clusterApiUrl } from "npm:@solana/web3.js@1.95.3";
import bs58 from "npm:bs58@5.0.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { PER_ACTION_LIMIT_GEL, getMainAccount } from "./mockPayments.ts";
import type { PendingActionCard } from "./tools.ts";

const connection = new Connection(clusterApiUrl("devnet"), "confirmed");

async function sha256(input: string): Promise<Uint8Array> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return new Uint8Array(bytes);
}

/** Same user id always derives the same devnet wallet — no secret key is ever persisted. */
export async function getUserDevnetKeypair(userId: string): Promise<Keypair> {
  const pepper = Deno.env.get("SOLANA_WALLET_SEED_SECRET");
  if (!pepper) throw new Error("SOLANA_WALLET_SEED_SECRET is not configured.");
  const seed = await sha256(`fino-devnet-wallet:${pepper}:${userId}`);
  return Keypair.fromSeed(seed);
}

function getTreasuryKeypair(): Keypair {
  const secret = Deno.env.get("SOLANA_TREASURY_SECRET_KEY");
  if (!secret) throw new Error("SOLANA_TREASURY_SECRET_KEY is not configured.");
  return Keypair.fromSecretKey(bs58.decode(secret));
}

/** Real market data — SOL/USD from CoinGecko, USD/GEL from the same free FX API the app's currency tab already uses. Never a guessed rate. */
export async function getGelPerSol(): Promise<number> {
  const [solRes, fxRes] = await Promise.all([
    fetch("https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd"),
    fetch("https://open.er-api.com/v6/latest/USD"),
  ]);
  if (!solRes.ok || !fxRes.ok) throw new Error("Could not reach live price sources.");
  const solData = await solRes.json();
  const fxData = await fxRes.json();
  const solUsd = solData?.solana?.usd;
  const usdGel = fxData?.rates?.GEL;
  if (typeof solUsd !== "number" || typeof usdGel !== "number") throw new Error("Live price data was incomplete.");
  return solUsd * usdGel;
}

interface ProposeResult {
  error?: string;
  card?: PendingActionCard;
}

export async function proposeCryptoBuy(supabase: SupabaseClient, userId: string, input: { amountGel: number }): Promise<ProposeResult> {
  const { amountGel } = input;
  if (amountGel <= 0) return { error: "Error: amount must be a positive number." };
  if (amountGel > PER_ACTION_LIMIT_GEL) {
    return { error: `Error: ${amountGel} GEL is over the ${PER_ACTION_LIMIT_GEL} GEL per-action limit.` };
  }

  const account = await getMainAccount(supabase, userId);
  if (!account) return { error: "Error: no bank account found to buy from." };
  if (account.balance < amountGel) return { error: `Error: insufficient balance — the account only has ${account.balance} GEL.` };

  let gelPerSol: number;
  try {
    gelPerSol = await getGelPerSol();
  } catch (e) {
    return { error: `Error: couldn't reach live SOL price data (${e instanceof Error ? e.message : String(e)}). Try again shortly.` };
  }

  const { data, error } = await supabase
    .from("pending_actions")
    .insert({ user_id: userId, type: "crypto_buy", amount: amountGel, merchant: "SOL", from_account_id: account.id })
    .select()
    .single();
  if (error) return { error: `Error: ${error.message}` };

  return {
    card: {
      id: data.id,
      type: "crypto_buy",
      amount: amountGel,
      merchant: `${(amountGel / gelPerSol).toFixed(5)} SOL`,
      expiresAt: data.expires_at,
    },
  };
}

export interface CryptoBuyReceipt {
  amountGel: number;
  solAmount: number;
  txSignature: string;
  explorerUrl: string;
  walletAddress: string;
}

/** Called only from approvePendingAction — executes a REAL devnet transfer from the treasury to the user's own derived wallet. */
export async function executeCryptoBuy(userId: string, amountGel: number): Promise<{ error?: string; receipt?: CryptoBuyReceipt }> {
  let gelPerSol: number;
  try {
    gelPerSol = await getGelPerSol();
  } catch (e) {
    return { error: `Couldn't reach live SOL price data: ${e instanceof Error ? e.message : String(e)}` };
  }
  const solAmount = amountGel / gelPerSol;
  const lamports = Math.round(solAmount * LAMPORTS_PER_SOL);
  if (lamports <= 0) return { error: "Computed amount was too small to send." };

  const treasury = getTreasuryKeypair();
  const userKeypair = await getUserDevnetKeypair(userId);

  const treasuryBalance = await connection.getBalance(treasury.publicKey);
  if (treasuryBalance < lamports + 5000) {
    return { error: "The devnet treasury wallet is out of funds — needs a top-up from faucet.solana.com." };
  }

  const tx = new Transaction().add(
    SystemProgram.transfer({ fromPubkey: treasury.publicKey, toPubkey: userKeypair.publicKey, lamports })
  );

  let signature: string;
  try {
    signature = await sendAndConfirmTransaction(connection, tx, [treasury], { commitment: "confirmed" });
  } catch (e) {
    return { error: `Devnet transaction failed: ${e instanceof Error ? e.message : String(e)}` };
  }

  return {
    receipt: {
      amountGel,
      solAmount,
      txSignature: signature,
      explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
      walletAddress: userKeypair.publicKey.toBase58(),
    },
  };
}
