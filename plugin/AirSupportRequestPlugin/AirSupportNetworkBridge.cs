using System;
using System.Collections.Generic;
using Mirage;
using Mirage.Serialization;
using Newtonsoft.Json;
using NuclearOption.Networking;
using UnityEngine;
using VariousUtilities;

namespace AirSupportRequestPlugin
{
    public struct AirSupportC2SMessage
    {
        public string Json;
    }

    public struct AirSupportS2CMessage
    {
        public string Json;
    }

    internal sealed class AirSupportNetworkBridge
    {
        private static bool _serializersRegistered;

        private readonly AirSupportDirector _director;
        private readonly HashSet<INetworkPlayer> _moddedClients = new HashSet<INetworkPlayer>();

        private MessageHandler _boundServerHandler;
        private MessageHandler _boundClientHandler;
        private float _lastSyncPullTime = -100f;
        private bool _receivedHostSnapshot;

        public AirSupportStateSnapshot LatestSnapshot { get; private set; }
        public string LastFeedbackMessage { get; private set; } = "";
        public bool LastFeedbackIsError { get; private set; }
        public float LastFeedbackTime { get; private set; } = -100f;

        private static NetworkManagerNuclearOption TryGetNetworkManager()
        {
            return NetworkManagerNuclearOption.IsLoaded ? NetworkManagerNuclearOption.i : null;
        }

        private static bool IsClientAuthenticated(NetworkManagerNuclearOption nm)
        {
            if (nm == null || nm.Client == null || !nm.Client.Active || !nm.Client.IsConnected)
                return false;
            var netPlayer = nm.Client.Player;
            return netPlayer != null && netPlayer.IsAuthenticated;
        }

        public bool IsRemoteClient
        {
            get
            {
                try
                {
                    var nm = TryGetNetworkManager();
                    return nm != null && nm.Client != null && nm.Client.Active && (nm.Server == null || !nm.Server.Active);
                }
                catch { return false; }
            }
        }

        public bool IsHostModConfirmed => !IsRemoteClient || _receivedHostSnapshot;

        public AirSupportNetworkBridge(AirSupportDirector director)
        {
            _director = director;
            EnsureSerializersRegistered();
        }

        private static void EnsureSerializersRegistered()
        {
            if (_serializersRegistered) return;
            _serializersRegistered = true;

            Writer<AirSupportC2SMessage>.Write = (writer, msg) => writer.WriteString(msg.Json ?? "");
            Reader<AirSupportC2SMessage>.Read = (reader) => new AirSupportC2SMessage { Json = reader.ReadString() };

            Writer<AirSupportS2CMessage>.Write = (writer, msg) => writer.WriteString(msg.Json ?? "");
            Reader<AirSupportS2CMessage>.Read = (reader) => new AirSupportS2CMessage { Json = reader.ReadString() };

            MessagePacker.RegisterMessage<AirSupportC2SMessage>();
            MessagePacker.RegisterMessage<AirSupportS2CMessage>();
        }

        public void ResetClientState()
        {
            _moddedClients.Clear();
            LatestSnapshot = null;
            _receivedHostSnapshot = false;
            _lastSyncPullTime = -100f;
        }

        public void Dispose()
        {
            TryUnregisterHandlers();
            _moddedClients.Clear();
        }

        public void Tick()
        {
            var nm = TryGetNetworkManager();
            if (nm == null)
                return;

            // Bind server handler when server starts or restarts
            if (nm.Server != null && nm.Server.Active && nm.Server.MessageHandler != null)
            {
                if (!ReferenceEquals(_boundServerHandler, nm.Server.MessageHandler))
                {
                    _boundServerHandler = nm.Server.MessageHandler;
                    _moddedClients.Clear();
                    _boundServerHandler.RegisterHandler<AirSupportC2SMessage>(OnServerReceiveMessage, allowUnauthenticated: false);
                    AirSupportPlugin.Log?.LogInfo("Registered AirSupport server Mirage message handler.");
                }
            }
            else if (_boundServerHandler != null)
            {
                _boundServerHandler = null;
                _moddedClients.Clear();
            }

            // Bind client handler when client connects
            if (nm.Client != null && nm.Client.Active && nm.Client.MessageHandler != null)
            {
                if (!ReferenceEquals(_boundClientHandler, nm.Client.MessageHandler))
                {
                    _boundClientHandler = nm.Client.MessageHandler;
                    _receivedHostSnapshot = false;
                    _lastSyncPullTime = -100f;
                    _boundClientHandler.RegisterHandler<AirSupportS2CMessage>(OnClientReceiveMessage, allowUnauthenticated: false);
                    AirSupportPlugin.Log?.LogInfo("Registered AirSupport client Mirage message handler.");
                }

                // Only send SyncPull AFTER Mirage authentication AND local Player spawn complete.
                // Sending before IsAuthenticated causes Nuclear Option's server to ErrorKick with a 300s TimeoutManager ban!
                if (IsRemoteClient && !_receivedHostSnapshot && IsClientAuthenticated(nm)
                    && AirSupportDirector.TryGetLocalPlayer(out Player spawnedLocal) && spawnedLocal != null
                    && (Time.unscaledTime - _lastSyncPullTime) >= 4f)
                {
                    _lastSyncPullTime = Time.unscaledTime;
                    SendCommandToHost(new AirSupportClientCommand { Kind = WireCommandKind.SyncPull });
                }
            }
            else if (_boundClientHandler != null)
            {
                _boundClientHandler = null;
                _receivedHostSnapshot = false;
            }

            // Keep local-host / singleplayer snapshot up-to-date for local UI
            if (!IsRemoteClient && AirSupportDirector.TryGetLocalPlayer(out Player localP) && localP.HQ != null)
            {
                if (LatestSnapshot == null)
                {
                    LatestSnapshot = _director.BuildSnapshotForPlayer(localP.HQ, localP.PlayerIndex);
                }
            }
        }

        private void TryUnregisterHandlers()
        {
            try { _boundServerHandler?.UnregisterHandler<AirSupportC2SMessage>(); } catch { }
            try { _boundClientHandler?.UnregisterHandler<AirSupportS2CMessage>(); } catch { }
            _boundServerHandler = null;
            _boundClientHandler = null;
        }

        // ====================================================================
        // CLIENT -> HOST API (Called by AirSupportTool UI / Hotkeys)
        // ====================================================================

        public void SubmitRequest(AirSupportRequestPayload payload)
        {
            if (payload == null) return;

            if (!IsRemoteClient)
            {
                AirSupportDirector.TryGetLocalPlayer(out Player local);
                bool ok = _director.SubmitRequest(local, payload, out string msg, out _);
                if (!ok && !string.IsNullOrEmpty(msg))
                {
                    ApplyLocalNotice(new AirSupportRadioNotice { Message = msg, IsError = true, Duration = 4f });
                }
                if (local != null && local.HQ != null)
                {
                    LatestSnapshot = _director.BuildSnapshotForPlayer(local.HQ, local.PlayerIndex);
                }
                return;
            }

            SendCommandToHost(new AirSupportClientCommand
            {
                Kind = WireCommandKind.SubmitRequest,
                Request = payload
            });
        }

        public void RetargetTicket(int ticketId, TargetMode mode, List<uint> unitIds, string airbaseName, GlobalPosition anchor, bool hasAnchor)
        {
            if (!IsRemoteClient)
            {
                AirSupportDirector.TryGetLocalPlayer(out Player local);
                bool ok = _director.RetargetTicket(local, ticketId, mode, unitIds, airbaseName, anchor, hasAnchor, out string msg);
                if (!ok && !string.IsNullOrEmpty(msg))
                {
                    ApplyLocalNotice(new AirSupportRadioNotice { Message = msg, IsError = true, Duration = 3.5f });
                }
                if (local != null && local.HQ != null)
                {
                    LatestSnapshot = _director.BuildSnapshotForPlayer(local.HQ, local.PlayerIndex);
                }
                return;
            }

            SendCommandToHost(new AirSupportClientCommand
            {
                Kind = WireCommandKind.RetargetTicket,
                TicketId = ticketId,
                RetargetMode = mode,
                RetargetUnitIds = unitIds,
                RetargetAirbaseName = airbaseName,
                AnchorX = anchor.x,
                AnchorY = anchor.y,
                AnchorZ = anchor.z,
                HasAnchorPos = hasAnchor
            });
        }

        public void CancelTicket(int ticketId)
        {
            if (!IsRemoteClient)
            {
                AirSupportDirector.TryGetLocalPlayer(out Player local);
                bool ok = _director.CancelTicket(local, ticketId, out string msg);
                if (!ok && !string.IsNullOrEmpty(msg))
                {
                    ApplyLocalNotice(new AirSupportRadioNotice { Message = msg, IsError = true, Duration = 3.5f });
                }
                if (local != null && local.HQ != null)
                {
                    LatestSnapshot = _director.BuildSnapshotForPlayer(local.HQ, local.PlayerIndex);
                }
                return;
            }

            SendCommandToHost(new AirSupportClientCommand
            {
                Kind = WireCommandKind.CancelTicket,
                TicketId = ticketId
            });
        }

        private void SendCommandToHost(AirSupportClientCommand cmd)
        {
            try
            {
                var nm = TryGetNetworkManager();
                if (!IsClientAuthenticated(nm))
                    return;

                string json = JsonConvert.SerializeObject(cmd);
                nm.Client.Send(new AirSupportC2SMessage { Json = json });
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Failed to send AirSupportC2SMessage: {ex.Message}");
            }
        }

        // ====================================================================
        // SERVER RECEIVE & BROADCAST
        // ====================================================================

        private void OnServerReceiveMessage(INetworkPlayer netPlayer, AirSupportC2SMessage msg)
        {
            try
            {
                if (netPlayer == null || string.IsNullOrEmpty(msg.Json))
                    return;

                _moddedClients.Add(netPlayer);

                Player player = ResolvePlayerFromConnection(netPlayer);
                if (player == null)
                    return;

                var cmd = JsonConvert.DeserializeObject<AirSupportClientCommand>(msg.Json);
                if (cmd == null) return;

                switch (cmd.Kind)
                {
                    case WireCommandKind.SyncPull:
                        if (player.HQ != null)
                        {
                            SendSnapshotToClient(netPlayer, _director.BuildSnapshotForPlayer(player.HQ, player.PlayerIndex));
                        }
                        break;

                    case WireCommandKind.SubmitRequest:
                    {
                        bool ok = _director.SubmitRequest(player, cmd.Request, out string feedback, out _);
                        if (!ok && !string.IsNullOrEmpty(feedback))
                        {
                            SendNoticeToClient(netPlayer, new AirSupportRadioNotice { Message = feedback, IsError = true, Duration = 4f });
                        }
                        if (player.HQ != null)
                        {
                            SendSnapshotToClient(netPlayer, _director.BuildSnapshotForPlayer(player.HQ, player.PlayerIndex));
                        }
                        break;
                    }

                    case WireCommandKind.RetargetTicket:
                    {
                        GlobalPosition anchor = new GlobalPosition(cmd.AnchorX, cmd.AnchorY, cmd.AnchorZ);
                        bool ok = _director.RetargetTicket(player, cmd.TicketId, cmd.RetargetMode, cmd.RetargetUnitIds, cmd.RetargetAirbaseName, anchor, cmd.HasAnchorPos, out string feedback);
                        if (!ok && !string.IsNullOrEmpty(feedback))
                        {
                            SendNoticeToClient(netPlayer, new AirSupportRadioNotice { Message = feedback, IsError = true, Duration = 3.5f });
                        }
                        break;
                    }

                    case WireCommandKind.CancelTicket:
                    {
                        bool ok = _director.CancelTicket(player, cmd.TicketId, out string feedback);
                        if (!ok && !string.IsNullOrEmpty(feedback))
                        {
                            SendNoticeToClient(netPlayer, new AirSupportRadioNotice { Message = feedback, IsError = true, Duration = 3.5f });
                        }
                        break;
                    }
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error handling AirSupportC2SMessage: {ex}");
            }
        }

        public void BroadcastAllFactionSnapshots()
        {
            var nm = TryGetNetworkManager();

            // Update local listen-server / singleplayer UI snapshot directly
            AirSupportDirector.TryGetLocalPlayer(out Player local);
            if (local != null && local.HQ != null)
            {
                LatestSnapshot = _director.BuildSnapshotForPlayer(local.HQ, local.PlayerIndex);
            }

            if (nm == null || nm.Server == null || !nm.Server.Active || nm.GamePlayers == null || _moddedClients.Count == 0)
                return;

            // Prune disconnected clients & push tailored snapshots to each modded client
            _moddedClients.RemoveWhere(c => c == null || c.ConnectionHandle == null);

            for (int i = 0; i < nm.GamePlayers.Count; i++)
            {
                Player p = nm.GamePlayers[i];
                if (p == null || p.HQ == null || p.Owner == null || p == local) continue;
                if (!_moddedClients.Contains(p.Owner)) continue;

                var snap = _director.BuildSnapshotForPlayer(p.HQ, p.PlayerIndex);
                SendSnapshotToClient(p.Owner, snap);
            }
        }

        public void SendRadioNoticeToFaction(FactionHQ hq, int requesterPlayerIndex, string message, bool isError)
        {
            var notice = new AirSupportRadioNotice
            {
                Message = message,
                IsError = isError,
                Duration = isError ? 4.0f : 4.8f
            };

            // Deliver locally if local player belongs to this faction
            AirSupportDirector.TryGetLocalPlayer(out Player local);
            if (local != null && local.HQ == hq)
            {
                if (!isError || local.PlayerIndex == requesterPlayerIndex)
                {
                    ApplyLocalNotice(notice);
                }
            }

            // Deliver to modded remote clients on the same faction
            var nm = TryGetNetworkManager();
            if (nm == null || nm.Server == null || !nm.Server.Active || nm.GamePlayers == null || _moddedClients.Count == 0)
                return;

            for (int i = 0; i < nm.GamePlayers.Count; i++)
            {
                Player p = nm.GamePlayers[i];
                if (p == null || p.HQ != hq || p.Owner == null || p == local) continue;
                if (!_moddedClients.Contains(p.Owner)) continue;
                if (isError && p.PlayerIndex != requesterPlayerIndex) continue;

                SendNoticeToClient(p.Owner, notice);
            }
        }

        private void SendSnapshotToClient(INetworkPlayer netPlayer, AirSupportStateSnapshot snapshot)
        {
            try
            {
                var env = new AirSupportServerEnvelope
                {
                    Kind = WireServerKind.StateSnapshot,
                    Snapshot = snapshot
                };
                netPlayer.Send(new AirSupportS2CMessage { Json = JsonConvert.SerializeObject(env) });
            }
            catch { }
        }

        private void SendNoticeToClient(INetworkPlayer netPlayer, AirSupportRadioNotice notice)
        {
            try
            {
                var env = new AirSupportServerEnvelope
                {
                    Kind = WireServerKind.RadioNotice,
                    Notice = notice
                };
                netPlayer.Send(new AirSupportS2CMessage { Json = JsonConvert.SerializeObject(env) });
            }
            catch { }
        }

        // ====================================================================
        // CLIENT RECEIVE
        // ====================================================================

        private void OnClientReceiveMessage(INetworkPlayer _, AirSupportS2CMessage msg)
        {
            try
            {
                if (string.IsNullOrEmpty(msg.Json))
                    return;

                var env = JsonConvert.DeserializeObject<AirSupportServerEnvelope>(msg.Json);
                if (env == null) return;

                if (env.Kind == WireServerKind.StateSnapshot && env.Snapshot != null)
                {
                    _receivedHostSnapshot = true;
                    LatestSnapshot = env.Snapshot;
                }
                else if (env.Kind == WireServerKind.RadioNotice && env.Notice != null)
                {
                    _receivedHostSnapshot = true;
                    ApplyLocalNotice(env.Notice);
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error handling AirSupportS2CMessage: {ex}");
            }
        }

        private void ApplyLocalNotice(AirSupportRadioNotice notice)
        {
            if (notice == null || string.IsNullOrEmpty(notice.Message))
                return;

            LastFeedbackMessage = StripRichTags(notice.Message);
            LastFeedbackIsError = notice.IsError;
            LastFeedbackTime = Time.unscaledTime;

            if (AirSupportPlugin.PluginConfig != null && AirSupportPlugin.PluginConfig.PostRadioReports.Value)
            {
                AircraftHelper.PostCockpitReport(true, notice.Message, notice.Duration);
            }
        }

        private static string StripRichTags(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Replace("<b>", "").Replace("</b>", "");
        }

        private static Player ResolvePlayerFromConnection(INetworkPlayer netPlayer)
        {
            if (netPlayer == null) return null;
            try
            {
                if (netPlayer.Identity != null)
                {
                    var p = netPlayer.Identity.GetComponent<Player>();
                    if (p != null) return p;
                }
            }
            catch { }

            try
            {
                var nm = TryGetNetworkManager();
                if (nm?.GamePlayers != null)
                {
                    for (int i = 0; i < nm.GamePlayers.Count; i++)
                    {
                        var p = nm.GamePlayers[i];
                        if (p != null && p.Owner == netPlayer)
                            return p;
                    }
                }
            }
            catch { }
            return null;
        }
    }
}
