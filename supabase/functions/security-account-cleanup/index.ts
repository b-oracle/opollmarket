import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3";
const tables: Record<string, string[]> = {"twitter_tokens": ["user_id"], "stories": ["user_id"], "boundlesspay_accounts": ["user_id"], "boundlesspay_events": ["user_id"], "boundlesspay_test_balances": ["user_id"], "support_tickets": ["user_id"], "sports_import_presets": ["created_by"], "analytics_events": ["user_id"], "pending_copy_trades": ["user_id"], "bsc_deposit_addresses": ["user_id"], "boundlesspay_transfers": ["user_id"], "withdrawal_requests": ["user_id"], "moderation_logs": ["user_id"], "notification_email_outbox": ["user_id"], "howto_videos": ["created_by"], "quick_trade_streaks": ["user_id"], "push_delivery_logs": ["user_id"], "status_likes": ["user_id"], "market_broadcasts": ["user_id"], "boundlesspay_checkouts": ["user_id"], "copy_settings": ["user_id"], "kyc_submissions": ["user_id"], "insurance_claims": ["user_id"], "webhook_logs": ["user_id"], "bsc_deposit_events": ["user_id"], "support_messages": ["user_id"], "balance_debts": ["user_id"], "crypto_round_spawn_log": ["actor_id"], "community_memberships": ["user_id"], "api_keys": ["owner_id"], "status_reposts": ["user_id"], "dm_conversations": ["user_a", "user_b", "initiated_by"], "status_updates": ["user_id"], "kyc_device_logs": ["user_id"], "signup_device_fingerprints": ["user_id", "referrer_id"], "transactions": ["user_id"], "payaza_manual_credit_refs": ["user_id"], "status_comment_likes": ["user_id"], "space_reminders": ["user_id"], "notifications": ["user_id", "actor_id"], "revenue_shares": ["user_id"], "status_views": ["user_id"], "dm_call_events": ["actor_id"], "balances": ["user_id"], "social_ads": ["user_id"], "pending_commissions": ["user_id"], "aimtell_push_templates": ["created_by"], "user_fcm_tokens": ["user_id"], "webhook_failures": ["user_id"], "whatsapp_users": ["user_id"], "user_settings": ["user_id"], "space_bans": ["user_id"], "telegram_users": ["user_id"], "push_subscriptions": ["user_id"], "market_likes": ["user_id"], "bsc_sweep_jobs": ["user_id"], "admin_notification_broadcasts": ["created_by"], "scheduled_aimtell_pushes": ["created_by"], "referral_rewards": ["referrer_id", "referred_id"], "space_participants": ["user_id"], "user_security_attempts": ["user_id"], "user_security_settings": ["user_id"], "twitter_auth_sessions": ["user_id"], "space_messages": ["user_id"], "story_likes": ["user_id"], "creation_fee_escrows": ["user_id"], "dm_messages": ["sender_id"], "space_broadcasts": ["user_id"], "whatsapp_notification_prefs": ["user_id"], "follows": ["follower_id", "following_id"], "promo_banners": ["target_id", "created_by"], "space_gifts": ["sender_id", "recipient_id"], "community_messages": ["user_id"], "positions": ["user_id"], "quick_bets": ["user_id"], "status_comments": ["user_id"], "spaces": ["host_id"], "bookmarks": ["user_id"], "notification_email_claims": ["user_id"], "community_reads": ["user_id"], "limit_orders": ["user_id"], "bsc_rescan_cooldowns": ["user_id"], "polymarket_presets": ["created_by"]};
Deno.serve(async req => {
 const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});
 if(req.method==="OPTIONS")return reply({});
 if(req.method!=="POST")return reply({error:"Method not allowed"},405);
 const url=Deno.env.get("SUPABASE_URL"), key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!key)return reply({error:"Unavailable"},503);
 const admin=createClient(url,key);
 const token=req.headers.get("Authorization")?.replace(/^Bearer /,"");
 if(!token)return reply({error:"Unauthorized"},401);
 const {data:{user},error}=await admin.auth.getUser(token);
 if(error||!user)return reply({error:"Unauthorized"},401);
 const {data:owner}=await admin.rpc("has_role",{_user_id:user.id,_role:"super_admin"});
 if(!owner)return reply({error:"Super admin required"},403);
 const parsed=z.object({action:z.literal("remove_blocked_domain_accounts"),confirm:z.literal(true)}).strict().safeParse(await req.json().catch(()=>null));
 if(!parsed.success)return reply({error:"Explicit cleanup confirmation required"},400);
 let deleted=0;const failed:string[]=[];
 const {data:profiles,error:listError}=await admin.from("profiles").select("id,email").eq("is_blocked",true);
 if(listError)return reply({error:"Unable to load suspended accounts"},500);
 for(const p of profiles??[]){
  const {data:blocked}=await admin.rpc("email_domain_is_blocked",{_email:p.email});
  if(!blocked)continue;
  const {error:banError}=await admin.auth.admin.updateUserById(p.id,{ban_duration:"876000h"});
  if(banError){failed.push(p.id);continue;}
  // Remove uploads through the storage API before removing their owner.
  const {data:buckets,error:bucketError}=await admin.storage.listBuckets();
  let clean=!bucketError;
  for(const b of buckets??[]){
   const visit=async(prefix:string):Promise<void>=>{
    let offset=0;
    while(true){const {data:objects,error:e}=await admin.storage.from(b.id).list(prefix,{limit:100,offset});if(e){clean=false;return;}if(!objects?.length)return;
     const files:string[]=[];for(const o of objects){const path=prefix?`${prefix}/${o.name}`:o.name;if(o.id)files.push(path);else await visit(path);}
     if(files.length){const {error:e}=await admin.storage.from(b.id).remove(files);if(e){clean=false;return;}}else offset+=objects.length;
     if(objects.length<100)return;
    }
   };await visit(p.id);
  }
  if(!clean){failed.push(p.id);continue;}
  // Multiple passes resolve dependent rows before removing the auth account.
  for(let pass=0;pass<3;pass++)for(const [table,columns]of Object.entries(tables))for(const col of columns){await admin.from(table).delete().eq(col,p.id);}
  await admin.from("balance_ledger").delete().or(`user_id.eq.${p.id},actor_id.eq.${p.id}`);
  const {error:deleteError}=await admin.auth.admin.deleteUser(p.id);
  if(deleteError){failed.push(p.id);continue;}deleted++;
 }
 return reply({deleted,failed,retained:"Infrastructure logs and provider records cannot be erased by application cleanup."},failed.length?207:200);
});
