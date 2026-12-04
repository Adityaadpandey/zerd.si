// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "../src/ProofEscrow.sol";

contract ProofEscrowTest is Test {
    ProofEscrow escrow;
    uint256 verifierKey = 0xA11CE;
    address verifier;
    address payer = address(0xB0B);
    address agent = address(0xA9E47);
    bytes32 id = keccak256("fix-42");
    bytes32 receipt = keccak256("receipt");

    function setUp() public {
        verifier = vm.addr(verifierKey);
        escrow = new ProofEscrow(verifier);
        vm.deal(payer, 10 ether);
        vm.prank(payer);
        escrow.post{value: 5 ether}(id, agent, keccak256("issue"), uint64(block.timestamp + 1 days));
    }

    function sign(bytes32 taskId, bool verdict, uint256 key) internal view returns (uint8, bytes32, bytes32) {
        return vm.sign(key, escrow.digest(taskId, receipt, verdict));
    }

    function test_verified_work_pays_the_agent() public {
        (uint8 v, bytes32 r, bytes32 s) = sign(id, true, verifierKey);
        escrow.settle(id, receipt, true, v, r, s);
        assertEq(agent.balance, 5 ether);
    }

    function test_failed_work_refunds_the_client() public {
        (uint8 v, bytes32 r, bytes32 s) = sign(id, false, verifierKey);
        escrow.settle(id, receipt, false, v, r, s);
        assertEq(payer.balance, 10 ether);
        assertEq(agent.balance, 0);
    }

    function test_a_stranger_cannot_sign_a_verdict() public {
        (uint8 v, bytes32 r, bytes32 s) = sign(id, true, 0xBAD);
        vm.expectRevert(ProofEscrow.BadSignature.selector);
        escrow.settle(id, receipt, true, v, r, s);
    }

    function test_a_verdict_cannot_be_flipped_after_signing() public {
        (uint8 v, bytes32 r, bytes32 s) = sign(id, false, verifierKey);
        vm.expectRevert(ProofEscrow.BadSignature.selector);
        escrow.settle(id, receipt, true, v, r, s);
    }

    function test_cannot_settle_twice() public {
        (uint8 v, bytes32 r, bytes32 s) = sign(id, true, verifierKey);
        escrow.settle(id, receipt, true, v, r, s);
        vm.expectRevert(ProofEscrow.AlreadySettled.selector);
        escrow.settle(id, receipt, true, v, r, s);
    }

    function test_reclaim_only_after_the_deadline() public {
        vm.expectRevert(ProofEscrow.TooEarly.selector);
        escrow.reclaim(id);
        vm.warp(block.timestamp + 2 days);
        escrow.reclaim(id);
        assertEq(payer.balance, 10 ether);
    }
}
