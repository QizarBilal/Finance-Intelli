import { Router } from "express";
import { createHash, randomBytes } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { collections, getCollection, nextId, withoutMongoId, withoutMongoIds } from "@workspace/db";
import { issueSession, requireAuth, revokeSession, rotateSession } from "../middlewares/auth";
import { ensureDefaultAccount } from "../lib/accounts";
import { writeAudit } from "../lib/audit";
import { notifyUser } from "../lib/notifications";
import { SetupProfileBody, LoginBody, UpdateProfileBody, ChangePasswordBody } from "@workspace/api-zod";


const router = Router();
const authLimiter = rateLimit({ windowMs: 900_000, limit: 10, skipSuccessfulRequests: true, standardHeaders: "draft-8", legacyHeaders: false, message: { error: "Too many authentication attempts. Please wait before retrying." } });
const signupLimiter = rateLimit({ windowMs: 900_000, limit: 3, standardHeaders: "draft-8", legacyHeaders: false, message: { error: "Too many signup attempts. Please wait before trying again." } });
const profileResponse = (p: any) => ({ id:p.id,username:p.username,name:p.name,occupation:p.occupation,jobStatus:p.jobStatus,incomeType:p.incomeType,country:p.country,state:p.state,currency:p.currency,currencySymbol:p.currencySymbol,theme:p.theme,weekStarts:p.weekStarts,salaryFrequency:p.salaryFrequency,timezone:p.timezone,locale:p.locale,photo:p.photo,createdAt:new Date(p.createdAt).toISOString() });


router.get("/auth/check", async (_req,res)=>res.json({exists:true}));
router.post("/auth/setup", authLimiter, async (_req,res)=>res.status(410).json({error:"Direct account setup is disabled. Submit a signup request for owner approval."}));
router.post("/auth/signup", signupLimiter, async (req,res)=>{
  const parsed=SetupProfileBody.extend({name:z.string().trim().min(1).max(100),username:z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9._-]+$/),password:z.string().min(10).max(128),email:z.string().trim().email().max(254)}).safeParse(req.body);
  if(!parsed.success){res.status(400).json({error:parsed.error.message});return;}
  const data:any=parsed.data,username=data.username.trim().toLowerCase(),email=data.email.trim().toLowerCase();
  if(!/[A-Za-z]/.test(data.password)||!/[0-9]/.test(data.password)){res.status(400).json({error:"Use a password with at least 10 characters, including a letter and a number."});return;}
  const profiles=await getCollection(collections.profiles);
  await Promise.all([profiles.createIndex({username:1},{unique:true,name:"username_1"}),profiles.createIndex({email:1},{unique:true,partialFilterExpression:{email:{$type:"string"}},name:"profile_email_unique"})]);
  if(await profiles.findOne({$or:[{username},{email}]})){res.status(409).json({error:"That username or email is already registered."});return;}
  const now=new Date(),profile:any={id:await nextId(collections.profiles),username,passwordHash:await bcrypt.hash(data.password,12),name:data.name.trim(),email,occupation:data.occupation??null,jobStatus:data.jobStatus??null,incomeType:data.incomeType??null,country:data.country??null,state:data.state??null,currency:data.currency??"INR",currencySymbol:data.currencySymbol??"₹",theme:data.theme??"dark",weekStarts:data.weekStarts??"monday",salaryFrequency:data.salaryFrequency??null,timezone:"UTC",locale:"en-IN",photo:null,setupCompleted:true,failedLoginCount:0,lockedUntil:null,createdAt:now,updatedAt:now};
  try{await profiles.insertOne(profile);await ensureDefaultAccount(profile.id,profile.currency);}catch(error:any){await Promise.all([profiles.deleteOne({id:profile.id}),(await getCollection(collections.accounts)).deleteMany({profileId:profile.id})]);if(error?.code===11000){res.status(409).json({error:"That username or email is already registered."});return;}throw error;}
  try{await writeAudit(req,"signup","profile",profile.id,null,{username,email});}catch{/* Account creation must not be undone by audit logging. */}
  await issueSession(req,res,profile,true);res.status(201).json({token:"cookie-session",profile:profileResponse(profile)});
});
const hashApprovalToken = (token: string) => createHash("sha256").update(token).digest("hex");
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", "\"":"&quot;", "'":"&#39;" }[c]!));
async function sendApprovalEmail(data: any, approveUrl: string, rejectUrl: string) {
  const apiKey = process.env.RESEND_API_KEY, from = process.env.RESEND_FROM_EMAIL;
